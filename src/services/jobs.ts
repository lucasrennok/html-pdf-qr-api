import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { config } from '../config';
import { unavailable } from '../lib/http';

// Pedidos de PDF (assíncronos): situação de cada pedido.
// Na AWS ficam no DynamoDB (expiram sozinhos pelo TTL); localmente, em memória.
export type JobStatus = 'queued' | 'processing' | 'done' | 'failed';

export interface PdfJob {
  jobId: string;
  clientId: string;
  status: JobStatus;
  createdAt: string;
  updatedAt: string;
  /** Epoch em segundos: o DynamoDB apaga o registro depois disso (TTL). */
  expiresAt: number;
  attempts: number;
  outputKey?: string;
  bytes?: number;
  errorCode?: string;
}

export interface JobStore {
  create(job: PdfJob): Promise<void>;
  get(jobId: string): Promise<PdfJob | null>;
  /** Atualiza só se o status atual for um dos esperados (evita corrida entre execuções). */
  update(jobId: string, patch: Partial<PdfJob>, expected: JobStatus[]): Promise<boolean>;
}

let doc: DynamoDBDocumentClient | undefined;
function client(): DynamoDBDocumentClient {
  doc ??= DynamoDBDocumentClient.from(
    new DynamoDBClient({ region: config().AWS_REGION, maxAttempts: 3, retryMode: 'adaptive' }),
    { marshallOptions: { removeUndefinedValues: true } },
  );
  return doc;
}

export const dynamoJobStore: JobStore = {
  async create(job) {
    try {
      await client().send(
        new PutCommand({
          TableName: config().JOBS_TABLE,
          Item: job,
          ConditionExpression: 'attribute_not_exists(jobId)',
        }),
      );
    } catch (err) {
      throw unavailable('dynamodb', err);
    }
  },
  async get(jobId) {
    try {
      const out = await client().send(new GetCommand({ TableName: config().JOBS_TABLE, Key: { jobId } }));
      return (out.Item as PdfJob | undefined) ?? null;
    } catch (err) {
      throw unavailable('dynamodb', err);
    }
  },
  async update(jobId, patch, expected) {
    const fields = Object.entries({ ...patch, updatedAt: new Date().toISOString() }).filter(
      ([k, v]) => k !== 'jobId' && v !== undefined,
    );
    const names = Object.fromEntries(fields.map(([k], i) => [`#f${i}`, k]));
    const values = Object.fromEntries(fields.map(([, v], i) => [`:v${i}`, v]));
    const allowed = Object.fromEntries(expected.map((s, i) => [`:s${i}`, s]));
    try {
      await client().send(
        new UpdateCommand({
          TableName: config().JOBS_TABLE,
          Key: { jobId },
          UpdateExpression: `SET ${fields.map((_, i) => `#f${i} = :v${i}`).join(', ')}`,
          ConditionExpression: `#status IN (${Object.keys(allowed).join(', ')})`,
          ExpressionAttributeNames: { ...names, '#status': 'status' },
          ExpressionAttributeValues: { ...values, ...allowed },
        }),
      );
      return true;
    } catch (err) {
      if ((err as { name?: string }).name === 'ConditionalCheckFailedException') return false;
      throw unavailable('dynamodb', err);
    }
  },
};

const memory = new Map<string, PdfJob>();
export const memoryJobStore: JobStore = {
  async create(job) {
    memory.set(job.jobId, { ...job });
  },
  async get(jobId) {
    const job = memory.get(jobId);
    return job ? { ...job } : null;
  },
  async update(jobId, patch, expected) {
    const job = memory.get(jobId);
    if (!job || !expected.includes(job.status)) return false;
    memory.set(jobId, { ...job, ...patch, updatedAt: new Date().toISOString() });
    return true;
  },
};

export function jobStore(): JobStore {
  return config().JOBS_TABLE ? dynamoJobStore : memoryJobStore;
}
