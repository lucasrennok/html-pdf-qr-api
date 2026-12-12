// Testes de regressão de ponta a ponta contra a API rodando (container local,
// dev ou prod depois do deploy). Uso:
//   E2E_BASE_URL=http://localhost:3000 E2E_CLIENT_ID=... E2E_CLIENT_SECRET=... npm run test:e2e
import { beforeAll, describe, expect, it } from 'vitest';

const BASE = process.env.E2E_BASE_URL ?? '';
const CLIENT_ID = process.env.E2E_CLIENT_ID ?? '';
const CLIENT_SECRET = process.env.E2E_CLIENT_SECRET ?? '';
// No ambiente de produção não cria arquivos: só confere o que é só leitura e a segurança.
const READ_ONLY = process.env.E2E_READ_ONLY === 'true';

const post = (path: string, body: unknown, token?: string) =>
  fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

describe.skipIf(!BASE)('regressão E2E', () => {
  let token = '';

  beforeAll(async () => {
    const res = await post('/auth/token', { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    expect(res.status).toBe(200);
    token = ((await res.json()) as { accessToken: string }).accessToken;
  });

  it('health responde com cabeçalhos de segurança', async () => {
    const res = await fetch(`${BASE}/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('token: formato JWT com validade', async () => {
    const [, payload] = token.split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<string, number | string>;
    expect(Number(claims.exp) - Number(claims.iat)).toBeLessThanOrEqual(3600);
    expect(claims.sub).toBe(CLIENT_ID);
  });

  it('credenciais erradas: 401 sem dizer se o cliente existe', async () => {
    const a = await post('/auth/token', { clientId: CLIENT_ID, clientSecret: 'senha-errada-qualquer' });
    const b = await post('/auth/token', { clientId: 'nao-existe-xyz', clientSecret: 'senha-errada-qualquer' });
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(((await a.json()) as { message: string }).message).toBe(((await b.json()) as { message: string }).message);
  });

  it('rotas protegidas: 401 sem token e 403 com token inválido', async () => {
    expect((await post('/qrcode', { text: 'a' })).status).toBe(401);
    expect((await post('/pdf', { html: '<p>a</p>' }, 'eyJhbGciOiJub25lIn0.e30.')).status).toBe(403);
  });

  it('validação: corpo inválido é recusado com erro padronizado', async () => {
    const res = await post('/qrcode', { text: '' }, token);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
  });

  it.skipIf(READ_ONLY)('QR Code: cria, salva e o link baixa um PNG', async () => {
    const res = await post('/qrcode', { text: 'https://github.com/lucasrennok', size: 256 }, token);
    expect(res.status).toBe(201);
    const { url } = (await res.json()) as { url: string };
    const png = Buffer.from(await (await fetch(url)).arrayBuffer());
    expect(png.subarray(1, 4).toString()).toBe('PNG');
  });

  it.skipIf(READ_ONLY)('PDF: pedido 202, fila, status done e link que baixa o PDF', async () => {
    const res = await post('/pdf', { html: '<h1>Regressão</h1><img src="http://169.254.169.254/">' }, token);
    expect(res.status).toBe(202);
    const { jobId, statusUrl } = (await res.json()) as { jobId: string; statusUrl: string };
    expect(statusUrl).toBe(`/pdf/${jobId}`);
    let job: { status: string; url?: string } = { status: 'queued' };
    for (let i = 0; i < 60 && !['done', 'failed'].includes(job.status); i++) {
      await new Promise((r) => setTimeout(r, 1000));
      job = (await (await fetch(`${BASE}${statusUrl}`, { headers: { authorization: `Bearer ${token}` } })).json()) as {
        status: string;
        url?: string;
      };
    }
    expect(job.status).toBe('done');
    const pdf = Buffer.from(await (await fetch(job.url!)).arrayBuffer());
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('PDF: pedido de outro id não existe (404) e id inválido (400)', async () => {
    const h = { headers: { authorization: `Bearer ${token}` } };
    expect((await fetch(`${BASE}/pdf/${crypto.randomUUID()}`, h)).status).toBe(404);
    expect((await fetch(`${BASE}/pdf/nao-e-uuid`, h)).status).toBe(400);
  });

  it('documentação: OpenAPI e página interativa públicas', async () => {
    const doc = (await (await fetch(`${BASE}/openapi.json`)).json()) as { paths: Record<string, unknown> };
    expect(Object.keys(doc.paths)).toContain('/pdf/{jobId}');
    expect((await fetch(`${BASE}/docs`)).headers.get('content-security-policy')).toContain("default-src 'none'");
  });
});
