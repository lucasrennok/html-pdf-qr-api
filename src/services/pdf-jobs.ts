import { randomUUID } from 'node:crypto';
import { config } from '../config';
import { HttpError } from '../lib/http';
import { log } from '../lib/log';
import { jobStore, type PdfJob } from './jobs';
import { queue } from './queue';
import type { PdfRequest } from './schemas';
import { inputKey, storage } from './storage';

// Lado leve do PDF (Lambdas em zip): registra o pedido e consulta a situação.
// A geração em si fica na Lambda da fila (pdf-worker), a única com o Chromium.

export interface SubmittedJob {
  jobId: string;
  status: 'queued';
  statusUrl: string;
}

export async function submitPdfJob(clientId: string, input: PdfRequest): Promise<SubmittedJob> {
  const cfg = config();
  const jobId = randomUUID();
  const now = new Date();
  // 1. HTML no S3 (pode ter até MAX_HTML_BYTES; a fila leva só o id).
  await storage().put(inputKey(jobId), Buffer.from(JSON.stringify(input)), 'application/json', clientId);
  // 2. Registro do pedido.
  const job: PdfJob = {
    jobId,
    clientId,
    status: 'queued',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    expiresAt: Math.floor(now.getTime() / 1000) + cfg.JOB_TTL_DAYS * 86_400,
    attempts: 0,
  };
  await jobStore().create(job);
  // 3. Fila: a Lambda do PDF pega o pedido.
  await queue().send(jobId);
  log.info('pdf_job_queued', { jobId, clientId, htmlBytes: Buffer.byteLength(input.html) });
  return { jobId, status: 'queued', statusUrl: `/pdf/${jobId}` };
}

export interface JobView {
  jobId: string;
  status: PdfJob['status'];
  createdAt: string;
  updatedAt: string;
  url?: string;
  expiresIn?: number;
  bytes?: number;
  errorCode?: string;
}

export async function getPdfJob(clientId: string, jobId: string): Promise<JobView> {
  const job = await jobStore().get(jobId);
  // Pedido de outro cliente responde igual a inexistente (não revela que existe).
  if (!job || job.clientId !== clientId) throw new HttpError(404, 'JOB_NOT_FOUND', 'Pedido não encontrado.');
  const view: JobView = { jobId, status: job.status, createdAt: job.createdAt, updatedAt: job.updatedAt };
  if (job.status === 'done' && job.outputKey) {
    view.url = await storage().url(job.outputKey);
    view.expiresIn = config().FILE_URL_TTL_SECONDS;
    view.bytes = job.bytes;
  }
  if (job.status === 'failed') view.errorCode = job.errorCode;
  return view;
}
