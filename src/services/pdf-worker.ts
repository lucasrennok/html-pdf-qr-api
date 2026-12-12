import { HttpError } from '../lib/http';
import { errorText, log } from '../lib/log';
import { jobStore } from './jobs';
import { htmlToPdf } from './pdf';
import { pdfRequestSchema } from './schemas';
import { buildKey, inputKey, storage } from './storage';

// Lado pesado do PDF (Lambda da fila, com o Chromium): gera o PDF e salva no S3.
export const MAX_ATTEMPTS = 3;

/**
 * Processa um pedido. Seguro para repetir (a fila pode entregar a mesma mensagem
 * mais de uma vez): pedido já concluído é ignorado.
 * Erro temporário: lança para a fila tentar de novo. Na última tentativa, marca como falha.
 */
export async function processPdfJob(jobId: string, attempt = 1, timeBudgetMs?: number): Promise<void> {
  const store = jobStore();
  const job = await store.get(jobId);
  if (!job) {
    log.warn('pdf_job_missing', { jobId });
    return;
  }
  if (job.status === 'done' || job.status === 'failed') {
    log.info('pdf_job_already_finished', { jobId, status: job.status });
    return;
  }
  const started = Date.now();
  await store.update(jobId, { status: 'processing', attempts: attempt }, ['queued', 'processing']);

  const fail = async (errorCode: string) => {
    await store.update(jobId, { status: 'failed', errorCode }, ['processing']);
    await storage()
      .remove(inputKey(jobId))
      .catch(() => undefined);
    log.warn('pdf_job_failed', { jobId, clientId: job.clientId, errorCode, attempt });
  };

  const raw = await storage().get(inputKey(jobId));
  if (!raw) return fail('INPUT_MISSING');
  const parsed = pdfRequestSchema.safeParse(JSON.parse(raw.toString('utf8')));
  if (!parsed.success) return fail('INVALID_INPUT');

  try {
    const pdf = await htmlToPdf(parsed.data, { timeoutMs: timeBudgetMs });
    const outputKey = buildKey('pdfs', job.clientId, jobId);
    await storage().put(outputKey, pdf, 'application/pdf', job.clientId);
    await store.update(jobId, { status: 'done', outputKey, bytes: pdf.byteLength }, ['processing']);
    await storage()
      .remove(inputKey(jobId))
      .catch(() => undefined);
    log.info('pdf_job_done', {
      jobId,
      clientId: job.clientId,
      bytes: pdf.byteLength,
      durationMs: Date.now() - started,
    });
  } catch (err) {
    // Erro permanente (ex.: PDF grande demais): não adianta tentar de novo.
    if (err instanceof HttpError && err.status < 500) return fail(err.code);
    if (attempt >= MAX_ATTEMPTS) return fail('RENDER_FAILED');
    log.warn('pdf_job_retry', { jobId, attempt, error: errorText(err) });
    throw err;
  }
}
