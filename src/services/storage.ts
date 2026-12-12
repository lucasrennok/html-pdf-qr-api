import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, resolve, sep } from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config';
import { unavailable } from '../lib/http';

// Pastas do bucket (cada uma com o próprio prazo de expiração no template):
//   qrcodes/<cliente>/<data>/<uuid>.png   QR Codes
//   pdfs/<cliente>/<data>/<jobId>.pdf     PDFs prontos
//   jobs/<jobId>/input.json               HTML recebido (apagado depois de processar)
const KEY_PATTERN = /^(qrcodes|pdfs)\/[\w-]+\/\d{4}-\d{2}-\d{2}\/[\w-]+\.(png|pdf)$|^jobs\/[\w-]+\/input\.json$/;

export interface Storage {
  put(key: string, body: Buffer, contentType: string, owner?: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  remove(key: string): Promise<void>;
  /** Link temporário para baixar o arquivo. */
  url(key: string): Promise<string>;
}

function safeOwner(owner: string): string {
  return owner.replace(/[^\w-]/g, '_').slice(0, 64);
}

/** Chave de um arquivo do cliente (o cliente só acessa a própria pasta). */
export function buildKey(kind: 'qrcodes' | 'pdfs', owner: string, id: string = randomUUID(), now = new Date()): string {
  const ext = kind === 'qrcodes' ? 'png' : 'pdf';
  return `${kind}/${safeOwner(owner)}/${now.toISOString().slice(0, 10)}/${id}.${ext}`;
}

export function inputKey(jobId: string): string {
  return `jobs/${jobId}/input.json`;
}

export function isValidKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}

let s3: S3Client | undefined;
function client(): S3Client {
  // Novas tentativas automáticas com espera adaptativa antes de desistir.
  s3 ??= new S3Client({ region: config().AWS_REGION, maxAttempts: 3, retryMode: 'adaptive' });
  return s3;
}

/** S3 privado e criptografado: o arquivo só sai por link assinado que expira. */
export const s3Storage: Storage = {
  async put(key, body, contentType, owner) {
    try {
      await client().send(
        new PutObjectCommand({
          Bucket: config().FILES_BUCKET,
          Key: key,
          Body: body,
          ContentType: contentType,
          ServerSideEncryption: 'AES256',
          ...(owner ? { Metadata: { owner } } : {}),
        }),
      );
    } catch (err) {
      throw unavailable('s3', err);
    }
  },
  async get(key) {
    try {
      const out = await client().send(new GetObjectCommand({ Bucket: config().FILES_BUCKET, Key: key }));
      return out.Body ? Buffer.from(await out.Body.transformToByteArray()) : null;
    } catch (err) {
      if ((err as { name?: string }).name === 'NoSuchKey') return null;
      throw unavailable('s3', err);
    }
  },
  async remove(key) {
    try {
      await client().send(new DeleteObjectCommand({ Bucket: config().FILES_BUCKET, Key: key }));
    } catch (err) {
      throw unavailable('s3', err);
    }
  },
  async url(key) {
    const cfg = config();
    return getSignedUrl(client(), new GetObjectCommand({ Bucket: cfg.FILES_BUCKET, Key: key }), {
      expiresIn: cfg.FILE_URL_TTL_SECONDS,
    });
  },
};

/** Caminho local de uma chave, sem deixar sair da pasta base (path traversal). */
function localPath(key: string): string | null {
  if (!isValidKey(key)) return null;
  const base = resolve(config().LOCAL_STORAGE_DIR);
  const path = resolve(base, key);
  return path.startsWith(base + sep) ? path : null;
}

/** Só para desenvolvimento local: grava em disco e o servidor local entrega o arquivo. */
export const localStorage: Storage = {
  async put(key, body) {
    const path = localPath(key);
    if (!path) throw new Error(`Chave inválida: ${key}`);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- caminho validado por localPath
    await mkdir(dirname(path), { recursive: true });
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- caminho validado por localPath
    await writeFile(path, body);
  },
  async get(key) {
    return readLocalFile(key);
  },
  async remove(key) {
    const path = localPath(key);
    if (path) await rm(path, { force: true });
  },
  async url(key) {
    return `${config().PUBLIC_URL}/local-files/${key}`;
  },
};

export async function readLocalFile(key: string): Promise<Buffer | null> {
  const path = localPath(key);
  if (!path) return null;
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- caminho validado por localPath
    return await readFile(path);
  } catch {
    return null;
  }
}

export function storage(): Storage {
  return config().STORAGE === 's3' ? s3Storage : localStorage;
}
