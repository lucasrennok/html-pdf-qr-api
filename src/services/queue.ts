import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { config } from '../config';
import { unavailable } from '../lib/http';
import { errorText, log } from '../lib/log';

// Fila dos pedidos de PDF. A mensagem leva só o id do pedido (o HTML fica no S3),
// então nunca esbarra no limite de tamanho da mensagem.
export interface Queue {
  send(jobId: string): Promise<void>;
}

let sqs: SQSClient | undefined;

export const sqsQueue: Queue = {
  async send(jobId) {
    sqs ??= new SQSClient({ region: config().AWS_REGION, maxAttempts: 3, retryMode: 'adaptive' });
    try {
      await sqs.send(
        new SendMessageCommand({ QueueUrl: config().PDF_QUEUE_URL, MessageBody: JSON.stringify({ jobId }) }),
      );
    } catch (err) {
      throw unavailable('sqs', err);
    }
  },
};

// Local: processa logo em seguida, no mesmo processo (imita a Lambda acionada pela fila).
type Processor = (jobId: string) => Promise<void>;
let localProcessor: Processor | undefined;
const pending = new Set<Promise<void>>();

export function setLocalProcessor(fn: Processor | undefined): void {
  localProcessor = fn;
}

/** Só para os testes: espera os pedidos locais terminarem. */
export async function drainLocalQueue(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}

export const localQueue: Queue = {
  async send(jobId) {
    if (!localProcessor) return;
    const run = localProcessor(jobId)
      .catch((err: unknown) => log.error('local_job_failed', { jobId, error: errorText(err) }))
      .finally(() => pending.delete(run));
    pending.add(run);
  },
};

export function queue(): Queue {
  return config().PDF_QUEUE_URL ? sqsQueue : localQueue;
}
