import { beforeEach, describe, expect, it } from 'vitest';
import { resetConfig } from '../src/config';
import { clearAuthCache } from '../src/lib/auth';
import { main as health } from '../src/handlers/health';
import { main as qrcode } from '../src/handlers/qrcode';
import { main as token } from '../src/handlers/token';
import { readLocalFile } from '../src/services/storage';
import { event, parse } from './helpers';
import { TEST_CLIENT } from './setup';

beforeEach(() => {
  resetConfig();
  clearAuthCache();
});

describe('GET /health', () => {
  it('responde ok com cabeçalhos de segurança', async () => {
    const r = parse(await health(event({})));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'ok', stage: 'local' });
    expect(r.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(r.headers['Cache-Control']).toBe('no-store');
  });
});

describe('POST /auth/token', () => {
  it('emite token para credenciais válidas', async () => {
    const r = parse(await token(event({ body: { clientId: TEST_CLIENT.id, clientSecret: TEST_CLIENT.secret } })));
    expect(r.status).toBe(200);
    expect(r.body.tokenType).toBe('Bearer');
    expect(String(r.body.accessToken).split('.')).toHaveLength(3);
  });

  it('401 com a mesma mensagem para cliente inexistente e senha errada', async () => {
    const a = parse(await token(event({ body: { clientId: 'nao-existe', clientSecret: TEST_CLIENT.secret } })));
    const b = parse(await token(event({ body: { clientId: TEST_CLIENT.id, clientSecret: 'x'.repeat(20) } })));
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(a.body.message).toBe(b.body.message);
  });

  it('valida o corpo', async () => {
    expect(parse(await token(event({ raw: '{nao json' }))).status).toBe(400);
    expect(parse(await token(event({ body: { clientId: 'ab' } }))).body.error).toBe('VALIDATION_ERROR');
    expect(parse(await token(event({ raw: 'x'.repeat(5000) }))).status).toBe(413);
    expect(parse(await token(event({ body: {}, headers: { 'content-type': 'text/plain' } }))).status).toBe(415);
  });
});

describe('POST /qrcode', () => {
  it('gera o PNG, salva e devolve o link', async () => {
    const r = parse(
      await qrcode(
        event({ clientId: 'vitrine', body: { text: 'https://github.com/lucasrennok', includeBase64: true } }),
      ),
    );
    expect(r.status).toBe(201);
    expect(String(r.body.key)).toMatch(/^qrcodes\/vitrine\/\d{4}-\d{2}-\d{2}\/[\w-]+\.png$/);
    expect(r.body.url).toContain('/local-files/qrcodes/vitrine/');
    const png = Buffer.from(String(r.body.pngBase64), 'base64');
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect((await readLocalFile(String(r.body.key)))?.equals(png)).toBe(true);
  });

  it('sem base64 quando não pedido, e valida os campos', async () => {
    const r = parse(await qrcode(event({ clientId: 'vitrine', body: { text: 'oi' } })));
    expect(r.body.pngBase64).toBeUndefined();
    expect(parse(await qrcode(event({ clientId: 'vitrine', body: { text: '' } }))).status).toBe(400);
    expect(parse(await qrcode(event({ clientId: 'vitrine', body: { text: 'a', size: 5000 } }))).status).toBe(400);
    expect(parse(await qrcode(event({ clientId: 'vitrine', body: { text: 'a', darkColor: 'red' } }))).status).toBe(400);
  });

  it('não responde sem o cliente do authorizer', async () => {
    expect(parse(await qrcode(event({ body: { text: 'oi' } }))).status).toBe(401);
  });

  it('não deixa ler arquivos fora da pasta', async () => {
    expect(await readLocalFile('../../etc/passwd')).toBeNull();
    expect(await readLocalFile('qrcodes/x/2026-01-01/../../a.png')).toBeNull();
    expect(await readLocalFile('qrcodes/x/2026-01-01/nao-existe.png')).toBeNull();
  });
});
