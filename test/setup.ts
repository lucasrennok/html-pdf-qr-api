import { existsSync } from 'node:fs';
import { randomBytes, scryptSync } from 'node:crypto';

// Ambiente dos testes: chave e clientes gerados na hora (nada fixo no código).
export const TEST_CLIENT = { id: 'vitrine', secret: randomBytes(24).toString('base64url') };
export const QR_ONLY_CLIENT = { id: 'so-qrcode', secret: randomBytes(24).toString('base64url') };

function hash(secret: string): string {
  const salt = randomBytes(16);
  const out = scryptSync(secret, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${out.toString('base64')}`;
}

process.env.STAGE = 'local';
process.env.STORAGE = 'local';
process.env.LOCAL_STORAGE_DIR = `.data/test-${process.pid}`;
process.env.JWT_SIGNING_KEY = randomBytes(48).toString('base64url');
process.env.TOKEN_TTL_SECONDS = '900';
process.env.API_CLIENTS = JSON.stringify([
  { id: TEST_CLIENT.id, secretHash: hash(TEST_CLIENT.secret) },
  { id: QR_ONLY_CLIENT.id, secretHash: hash(QR_ONLY_CLIENT.secret), scopes: ['qrcode:create'] },
]);

// Chrome para os testes de PDF: o informado, ou um dos caminhos comuns no Linux.
const candidates = [
  process.env.CHROMIUM_PATH,
  '/usr/bin/google-chrome',
  '/opt/google/chrome/chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];
const chrome = candidates.find((p) => p && existsSync(p));
if (chrome) process.env.CHROMIUM_PATH = chrome;
else delete process.env.CHROMIUM_PATH;
process.env.LOG_LEVEL = 'warn';
