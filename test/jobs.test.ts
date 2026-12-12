import type { SQSEvent } from 'aws-lambda';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetConfig } from '../src/config';
import { HttpError } from '../src/lib/http';
import { main as status } from '../src/handlers/pdf-status';
import { main as worker, RESERVED_MS, renderBudget } from '../src/handlers/pdf-worker';
import { dynamoJobStore, memoryJobStore, type PdfJob } from '../src/services/jobs';
import * as pdf from '../src/services/pdf';
import { getPdfJob, submitPdfJob } from '../src/services/pdf-jobs';
import { MAX_ATTEMPTS, processPdfJob } from '../src/services/pdf-worker';
import { drainLocalQueue, localQueue, setLocalProcessor, sqsQueue } from '../src/services/queue';
import { inputKey, localStorage } from '../src/services/storage';
import { event, parse } from './helpers';

const input = { html: '<p>a</p>', format: 'A4', landscape: false, printBackground: true, margin: 'normal' } as const;

beforeEach(() => {
  resetConfig();
  setLocalProcessor(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ['JOBS_TABLE', 'PDF_QUEUE_URL', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']) delete process.env[k];
  resetConfig();
});

describe('pedidos de PDF', () => {
  it('registra o pedido, guarda o HTML e coloca na fila', async () => {
    const sent: string[] = [];
    setLocalProcessor(async (id) => {
      sent.push(id);
    });
    const job = await submitPdfJob('vitrine', input);
    await drainLocalQueue();
    expect(sent).toEqual([job.jobId]);
    expect(await memoryJobStore.get(job.jobId)).toMatchObject({ clientId: 'vitrine', status: 'queued', attempts: 0 });
    const saved = JSON.parse(String(await localStorage.get(inputKey(job.jobId))));
    expect(saved.html).toBe('<p>a</p>');
    const ttl = (await memoryJobStore.get(job.jobId))!.expiresAt - Math.floor(Date.now() / 1000);
    expect(ttl).toBeGreaterThan(7 * 86_400 - 10);
    expect(ttl).toBeLessThanOrEqual(7 * 86_400);
  });

  it('consulta: pedido de outro cliente ou inexistente responde 404', async () => {
    const job = await submitPdfJob('vitrine', input);
    await expect(getPdfJob('outro', job.jobId)).rejects.toMatchObject({ status: 404, code: 'JOB_NOT_FOUND' });
    await expect(getPdfJob('vitrine', crypto.randomUUID())).rejects.toMatchObject({ status: 404 });
    expect(await getPdfJob('vitrine', job.jobId)).toMatchObject({ status: 'queued' });
    const bad = parse(await status({ ...event({ clientId: 'vitrine' }), pathParameters: { jobId: 'x' } } as never));
    expect(bad.status).toBe(400);
  });

  it('falha aparece com o motivo, sem link', async () => {
    const job = await submitPdfJob('vitrine', input);
    await memoryJobStore.update(job.jobId, { status: 'failed', errorCode: 'PDF_TOO_LARGE' }, ['queued']);
    const view = await getPdfJob('vitrine', job.jobId);
    expect(view).toMatchObject({ status: 'failed', errorCode: 'PDF_TOO_LARGE' });
    expect(view.url).toBeUndefined();
  });
});

describe('Lambda da fila (worker)', () => {
  it('gera, salva, marca como pronto e é segura para repetir', async () => {
    const render = vi.spyOn(pdf, 'htmlToPdf').mockResolvedValue(Buffer.from('%PDF-teste'));
    const job = await submitPdfJob('vitrine', input);
    await processPdfJob(job.jobId);
    const done = (await memoryJobStore.get(job.jobId)) as PdfJob;
    expect(done).toMatchObject({ status: 'done', bytes: 10, attempts: 1 });
    expect(done.outputKey).toMatch(/^pdfs\/vitrine\/\d{4}-\d{2}-\d{2}\//);
    expect(done.outputKey!.endsWith(`/${job.jobId}.pdf`)).toBe(true);
    expect(String(await localStorage.get(done.outputKey!))).toBe('%PDF-teste');
    expect(await localStorage.get(inputKey(job.jobId))).toBeNull();
    await processPdfJob(job.jobId);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('erro temporário: tenta de novo; na última tentativa marca como falha', async () => {
    vi.spyOn(pdf, 'htmlToPdf').mockRejectedValue(new Error('timeout do Chrome'));
    const job = await submitPdfJob('vitrine', input);
    await expect(processPdfJob(job.jobId, 1)).rejects.toThrow('timeout');
    expect((await memoryJobStore.get(job.jobId))?.status).toBe('processing');
    await processPdfJob(job.jobId, MAX_ATTEMPTS);
    expect(await memoryJobStore.get(job.jobId)).toMatchObject({ status: 'failed', errorCode: 'RENDER_FAILED' });
    expect(await localStorage.get(inputKey(job.jobId))).toBeNull();
  });

  it('erro permanente (PDF grande demais): falha na hora, sem nova tentativa', async () => {
    vi.spyOn(pdf, 'htmlToPdf').mockRejectedValue(new HttpError(413, 'PDF_TOO_LARGE', 'grande'));
    const job = await submitPdfJob('vitrine', input);
    await processPdfJob(job.jobId, 1);
    expect(await memoryJobStore.get(job.jobId)).toMatchObject({ status: 'failed', errorCode: 'PDF_TOO_LARGE' });
  });

  it('erro 500 do próprio serviço conta como temporário (tenta de novo)', async () => {
    vi.spyOn(pdf, 'htmlToPdf').mockRejectedValue(new HttpError(500, 'RENDER_ERROR', 'falhou'));
    const job = await submitPdfJob('vitrine', input);
    await expect(processPdfJob(job.jobId, 1)).rejects.toMatchObject({ status: 500 });
    expect((await memoryJobStore.get(job.jobId))?.status).toBe('processing');
  });

  it('pedido já concluído não é refeito', async () => {
    const spy = vi.spyOn(pdf, 'htmlToPdf');
    const job = await submitPdfJob('vitrine', input);
    await memoryJobStore.update(job.jobId, { status: 'failed' }, ['queued']);
    await processPdfJob(job.jobId);
    expect(spy).not.toHaveBeenCalled();
  });

  it('handler SQS usa o número da tentativa da fila (última tentativa marca falha)', async () => {
    vi.spyOn(pdf, 'htmlToPdf').mockRejectedValue(new Error('falhou'));
    const job = await submitPdfJob('vitrine', input);
    const last = { ApproximateReceiveCount: String(MAX_ATTEMPTS) };
    const sqs = { Records: [{ messageId: 'm1', body: JSON.stringify({ jobId: job.jobId }), attributes: last }] };
    expect(await worker(sqs as unknown as SQSEvent)).toEqual({ batchItemFailures: [] });
    expect(await memoryJobStore.get(job.jobId)).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS });
    // Sem o atributo, conta como primeira tentativa: volta para a fila.
    const again = await submitPdfJob('vitrine', input);
    const first = { Records: [{ messageId: 'm2', body: JSON.stringify({ jobId: again.jobId }) }] };
    expect(await worker(first as unknown as SQSEvent)).toEqual({ batchItemFailures: [{ itemIdentifier: 'm2' }] });
    expect((await memoryJobStore.get(again.jobId))?.attempts).toBe(1);
  });

  it('HTML sumido ou inválido: falha com o motivo; pedido inexistente é ignorado', async () => {
    const a = await submitPdfJob('vitrine', input);
    await localStorage.remove(inputKey(a.jobId));
    await processPdfJob(a.jobId);
    expect((await memoryJobStore.get(a.jobId))?.errorCode).toBe('INPUT_MISSING');
    const b = await submitPdfJob('vitrine', input);
    await localStorage.put(inputKey(b.jobId), Buffer.from('{"html":""}'), 'application/json');
    await processPdfJob(b.jobId);
    expect((await memoryJobStore.get(b.jobId))?.errorCode).toBe('INVALID_INPUT');
    await expect(processPdfJob(crypto.randomUUID())).resolves.toBeUndefined();
  });

  it('handler SQS devolve só as mensagens que falharam', async () => {
    vi.spyOn(pdf, 'htmlToPdf').mockRejectedValue(new Error('falhou'));
    const job = await submitPdfJob('vitrine', input);
    const ok = await submitPdfJob('vitrine', input);
    await memoryJobStore.update(ok.jobId, { status: 'done' }, ['queued']);
    const sqs = {
      Records: [
        { messageId: 'm1', body: JSON.stringify({ jobId: job.jobId }), attributes: { ApproximateReceiveCount: '1' } },
        { messageId: 'm2', body: JSON.stringify({ jobId: ok.jobId }), attributes: { ApproximateReceiveCount: '1' } },
        { messageId: 'm3', body: 'não é json', attributes: {} },
      ],
    } as unknown as SQSEvent;
    expect(await worker(sqs)).toEqual({ batchItemFailures: [{ itemIdentifier: 'm1' }, { itemIdentifier: 'm3' }] });
  });
});

describe('limites configuráveis do PDF', () => {
  it('usa o padrão (90 s, 50 MB) ou o valor das variáveis de ambiente', () => {
    expect(pdf.pdfLimits()).toEqual({ timeoutMs: 90_000, maxBytes: 50 * 1024 * 1024 });
    process.env.PDF_RENDER_TIMEOUT_SECONDS = '30';
    process.env.MAX_PDF_MB = '5';
    resetConfig();
    try {
      expect(pdf.pdfLimits()).toEqual({ timeoutMs: 30_000, maxBytes: 5 * 1024 * 1024 });
    } finally {
      delete process.env.PDF_RENDER_TIMEOUT_SECONDS;
      delete process.env.MAX_PDF_MB;
    }
  });

  it('o Chrome nunca usa mais tempo do que a Lambda ainda tem (guardando tempo para salvar)', () => {
    expect(renderBudget()).toBeUndefined();
    expect(renderBudget({ getRemainingTimeInMillis: () => 120_000 })).toBe(120_000 - RESERVED_MS);
    expect(renderBudget({ getRemainingTimeInMillis: () => 1_000 })).toBe(5_000);
  });

  it('o worker repassa o tempo disponível para a geração do PDF', async () => {
    const spy = vi.spyOn(pdf, 'htmlToPdf').mockResolvedValue(Buffer.from('%PDF-1.4'));
    const job = await submitPdfJob('vitrine', input);
    const sqs = { Records: [{ messageId: 'm1', body: JSON.stringify({ jobId: job.jobId }), attributes: {} }] };
    const context = { getRemainingTimeInMillis: () => 60_000 };
    expect(await worker(sqs as unknown as SQSEvent, context as never)).toEqual({ batchItemFailures: [] });
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ html: '<p>a</p>' }), { timeoutMs: 40_000 });
    expect((await memoryJobStore.get(job.jobId))?.status).toBe('done');
  });
});

describe('AWS: fila SQS e tabela DynamoDB', () => {
  const aws = () => {
    process.env.JOBS_TABLE = 'tabela';
    process.env.PDF_QUEUE_URL = 'https://sqs.us-east-1.amazonaws.com/1/fila';
    process.env.AWS_ACCESS_KEY_ID = 'x';
    process.env.AWS_SECRET_ACCESS_KEY = 'y';
    resetConfig();
  };

  it('SQS: manda só o id do pedido; falha vira 503', async () => {
    aws();
    const { SQSClient } = await import('@aws-sdk/client-sqs');
    const send = vi.spyOn(SQSClient.prototype, 'send').mockResolvedValueOnce({} as never);
    await sqsQueue.send('job-1');
    const cmd = (send.mock.calls[0][0] as unknown as { input: Record<string, unknown> }).input;
    expect(cmd).toEqual({ QueueUrl: 'https://sqs.us-east-1.amazonaws.com/1/fila', MessageBody: '{"jobId":"job-1"}' });
    send.mockRejectedValueOnce(new Error('fora do ar') as never);
    await expect(sqsQueue.send('job-2')).rejects.toMatchObject({ status: 503 });
  });

  it('DynamoDB: cria sem sobrescrever, atualiza com condição e trata conflito', async () => {
    aws();
    const { DynamoDBDocumentClient } = await import('@aws-sdk/lib-dynamodb');
    const send = vi.spyOn(DynamoDBDocumentClient.prototype, 'send');
    send.mockResolvedValueOnce({} as never);
    const job = { jobId: 'j', clientId: 'c', status: 'queued' } as PdfJob;
    await dynamoJobStore.create(job);
    const put = (send.mock.calls[0][0] as unknown as { input: Record<string, unknown> }).input;
    expect(put).toMatchObject({ TableName: 'tabela', ConditionExpression: 'attribute_not_exists(jobId)' });

    send.mockResolvedValueOnce({ Item: job } as never);
    expect(await dynamoJobStore.get('j')).toEqual(job);
    send.mockResolvedValueOnce({} as never);
    expect(await dynamoJobStore.get('x')).toBeNull();

    send.mockResolvedValueOnce({} as never);
    expect(await dynamoJobStore.update('j', { status: 'done', bytes: 3 }, ['processing'])).toBe(true);
    const upd = (send.mock.calls[3][0] as unknown as { input: Record<string, unknown> }).input;
    expect(upd.ConditionExpression).toBe('#status IN (:s0)');
    expect(upd.TableName).toBe('tabela');
    expect(upd.Key).toEqual({ jobId: 'j' });
    expect(upd.UpdateExpression).toBe('SET #f0 = :v0, #f1 = :v1, #f2 = :v2');
    expect(upd.ExpressionAttributeNames).toEqual({
      '#f0': 'status',
      '#f1': 'bytes',
      '#f2': 'updatedAt',
      '#status': 'status',
    });
    expect(upd.ExpressionAttributeValues).toMatchObject({ ':s0': 'processing', ':v0': 'done', ':v1': 3 });

    // jobId nunca é alterado e campos vazios não entram; vários status esperados viram uma lista.
    send.mockResolvedValueOnce({} as never);
    await dynamoJobStore.update('j', { jobId: 'outro', errorCode: undefined, attempts: 2 }, ['queued', 'processing']);
    const upd2 = (send.mock.calls[4][0] as unknown as { input: Record<string, unknown> }).input;
    expect(upd2.UpdateExpression).toBe('SET #f0 = :v0, #f1 = :v1');
    expect(upd2.ExpressionAttributeNames).toEqual({ '#f0': 'attempts', '#f1': 'updatedAt', '#status': 'status' });
    expect(upd2.ConditionExpression).toBe('#status IN (:s0, :s1)');
    const get = (send.mock.calls[1][0] as unknown as { input: Record<string, unknown> }).input;
    expect(get).toEqual({ TableName: 'tabela', Key: { jobId: 'j' } });

    send.mockRejectedValueOnce(Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' }) as never);
    expect(await dynamoJobStore.update('j', { status: 'done' }, ['processing'])).toBe(false);
    send.mockRejectedValueOnce(new Error('fora do ar') as never);
    await expect(dynamoJobStore.get('j')).rejects.toMatchObject({ status: 503 });
    send.mockRejectedValueOnce(new Error('fora do ar') as never);
    await expect(dynamoJobStore.create(job)).rejects.toMatchObject({ status: 503 });
    send.mockRejectedValueOnce(new Error('fora do ar') as never);
    await expect(dynamoJobStore.update('j', { status: 'done' }, ['processing'])).rejects.toMatchObject({ status: 503 });
  });

  it('memória: só atualiza se o status atual for o esperado', async () => {
    const job = { jobId: 'm1', clientId: 'c', status: 'queued', attempts: 0 } as PdfJob;
    await memoryJobStore.create(job);
    expect(await memoryJobStore.update('m1', { status: 'done' }, ['processing'])).toBe(false);
    expect(await memoryJobStore.update('nao-existe', { status: 'done' }, ['queued'])).toBe(false);
    expect(await memoryJobStore.update('m1', { status: 'processing' }, ['queued'])).toBe(true);
    expect((await memoryJobStore.get('m1'))!.status).toBe('processing');
  });

  it('fila local sem processador não faz nada', async () => {
    await expect(localQueue.send('x')).resolves.toBeUndefined();
  });
});
