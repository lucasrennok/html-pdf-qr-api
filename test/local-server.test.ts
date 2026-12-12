import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetConfig } from '../src/config';
import { clearAuthCache } from '../src/lib/auth';
import { createLocalServer } from '../src/local-server';
import { QR_ONLY_CLIENT, TEST_CLIENT } from './setup';

// Fluxo completo como no API Gateway: token -> authorizer -> rota.
let base = '';
const server = createLocalServer();

beforeAll(async () => {
  resetConfig();
  clearAuthCache();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.PUBLIC_URL = base;
  resetConfig();
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const post = (path: string, body: unknown, token?: string) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

async function tokenFor(c: { id: string; secret: string }): Promise<string> {
  const r = await post('/auth/token', { clientId: c.id, clientSecret: c.secret });
  return ((await r.json()) as { accessToken: string }).accessToken;
}

describe('servidor local', () => {
  it('rotas protegidas: 401 sem token, 403 com token inválido ou sem permissão', async () => {
    expect((await post('/qrcode', { text: 'a' })).status).toBe(401);
    expect((await post('/qrcode', { text: 'a' }, 'a.b.c')).status).toBe(403);
    const qrOnly = await tokenFor(QR_ONLY_CLIENT);
    expect((await post('/pdf', { html: '<p>a</p>' }, qrOnly)).status).toBe(403);
  });

  it('gera QR Code com token e entrega o arquivo salvo', async () => {
    const t = await tokenFor(TEST_CLIENT);
    const r = await post('/qrcode', { text: 'https://github.com/lucasrennok' }, t);
    expect(r.status).toBe(201);
    const { url } = (await r.json()) as { url: string };
    const file = await fetch(url);
    expect(file.headers.get('content-type')).toBe('image/png');
  });

  it('openapi, health, 404, 405 e arquivo inexistente', async () => {
    expect(((await (await fetch(`${base}/openapi.json`)).json()) as { openapi: string }).openapi).toBe('3.1.0');
    expect((await fetch(`${base}/health`)).status).toBe(200);
    expect((await fetch(`${base}/nada`)).status).toBe(404);
    expect((await fetch(`${base}/pdf`)).status).toBe(405);
    expect((await fetch(`${base}/local-files/..%2F..%2Fetc%2Fpasswd`)).status).toBe(404);
  });

  it('recusa corpo grande demais', async () => {
    const r = await fetch(`${base}/auth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: 'x'.repeat(3 * 1024 * 1024),
    });
    expect(r.status).toBe(413);
  });
});
