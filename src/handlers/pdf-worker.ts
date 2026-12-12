import type { Context, SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { errorText, log } from '../lib/log';
import { processPdfJob } from '../services/pdf-worker';

// Tempo guardado no fim da execução para salvar o PDF no S3 e atualizar o pedido.
export const RESERVED_MS = 20_000;

/** Quanto tempo o Chrome pode usar sem estourar o tempo da Lambda (o limite configurado continua valendo). */
export function renderBudget(context?: Pick<Context, 'getRemainingTimeInMillis'>): number | undefined {
  if (!context?.getRemainingTimeInMillis) return undefined;
  return Math.max(5_000, context.getRemainingTimeInMillis() - RESERVED_MS);
}

// Lambda acionada pela fila SQS: gera os PDFs (sem o limite de 30 s da API).
// Devolve só as mensagens que falharam: a fila tenta de novo só essas e, depois de 3
// tentativas, manda para a fila de mensagens mortas (DLQ), que dispara um alarme.
export async function main(event: SQSEvent, context?: Context): Promise<SQSBatchResponse> {
  const failures: SQSBatchResponse['batchItemFailures'] = [];
  for (const record of event.Records) {
    let jobId = '';
    try {
      jobId = String((JSON.parse(record.body) as { jobId?: unknown }).jobId ?? '');
      const attempt = Number(record.attributes?.ApproximateReceiveCount ?? '1');
      await processPdfJob(jobId, attempt, renderBudget(context));
    } catch (err) {
      log.error('pdf_worker_error', { jobId, messageId: record.messageId, error: errorText(err) });
      failures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures: failures };
}
