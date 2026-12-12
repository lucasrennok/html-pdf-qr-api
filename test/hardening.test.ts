// Casos de borda que garantem as regras exatas (limites, formatos e mensagens).
// Também mantêm alta a nota dos testes de mutação.
import QRCode from 'qrcode';
import { SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as z from '../src/lib/z';
import { resetConfig } from '../src/config';
import { clearAuthCache, issueToken, loadAuthSecret, verifyAuthorization, verifySecret } from '../src/lib/auth';
import { handler, HttpError, json, parseBody, unavailable } from '../src/lib/http';
import { main as authorizer } from '../src/handlers/authorizer';
import { main as token } from '../src/handlers/token';
import { generateQrPng, qrRequestSchema } from '../src/services/qrcode';
import { buildKey, readLocalFile, s3Storage } from '../src/services/storage';
import { event, parse } from './helpers';
import { TEST_CLIENT } from './setup';

const ORIGINAL_CLIENTS = process.env.API_CLIENTS;
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  process.env.API_CLIENTS = ORIGINAL_CLIENTS;
  for (const k of ['AUTH_SECRET_ARN', 'STORAGE', 'FILES_BUCKET']) delete process.env[k];
  resetConfig();
  clearAuthCache();
});

describe('respostas HTTP', () => {
  it('cabeçalhos de segurança exatos e id da requisição', () => {
    const r = json(200, {}, 'req-1') as { headers: Record<string, string> };
    expect(r.headers).toEqual({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Request-Id': 'req-1',
    });
    expect((json(200, {}) as { headers: Record<string, string> }).headers['X-Request-Id']).toBeUndefined();
  });

  it('Retry-After só em 503; erro inesperado vira 500 genérico', async () => {
    const ok = handler(
      async () => {
        throw new HttpError(400, 'X', 'y');
      },
      { chaos: false },
    );
    expect(parse(await ok(event({}))).headers['Retry-After']).toBeUndefined();
    const boom = handler(
      async () => {
        throw new Error('segredo interno');
      },
      { chaos: false },
    );
    const r = parse(await boom(event({})));
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: 'INTERNAL_ERROR', message: 'Erro interno.', requestId: 'test' });
    const noCtx = handler(async (_e, id) => json(200, { id }), { chaos: false });
    expect(parse(await noCtx({} as never)).body).toEqual({ id: 'local' });
  });

  it('unavailable: 503 padronizado', () => {
    const e = unavailable('s3', new Error('x'));
    expect([e.status, e.code, e.message]).toEqual([
      503,
      'SERVICE_UNAVAILABLE',
      'Serviço temporariamente indisponível. Tente de novo.',
    ]);
  });

  it('parseBody: tipo, tamanho exato, base64 e mensagens', () => {
    const schema = z.object({ a: z.string().check(z.minLength(2)) });
    const ev = (body: string, headers: Record<string, string> = {}, b64 = false) =>
      ({ headers, body: b64 ? Buffer.from(body).toString('base64') : body, isBase64Encoded: b64 }) as never;
    const msg = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return [(e as HttpError).status, (e as HttpError).code, (e as HttpError).message];
      }
      return null;
    };
    expect(parseBody(ev('{"a":"ok"}', { 'Content-Type': 'application/json' }), schema, 10)).toEqual({ a: 'ok' });
    expect(parseBody(ev('{"a":"ok"}', { 'content-type': 'application/json' }, true), schema, 10)).toEqual({ a: 'ok' });
    expect(msg(() => parseBody(ev('{"a":"ok"}', { 'content-type': 'application/json' }), schema, 9))).toEqual([
      413,
      'PAYLOAD_TOO_LARGE',
      'O corpo passa do limite de 9 bytes.',
    ]);
    expect(msg(() => parseBody(ev('{}', { 'content-type': 'text/plain; x=application/json' }), schema, 99))).toEqual([
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Envie o corpo como application/json.',
    ]);
    expect(msg(() => parseBody(ev('{}'), schema, 99))?.[0]).toBe(415);
    expect(msg(() => parseBody(ev('{x', { 'content-type': 'application/json' }), schema, 99))).toEqual([
      400,
      'INVALID_JSON',
      'O corpo não é um JSON válido.',
    ]);
    expect(msg(() => parseBody(ev('{"a":"x"}', { 'content-type': 'application/json' }), schema, 99))?.[2]).toMatch(
      /^a: /,
    );
    expect(msg(() => parseBody(ev('"x"', { 'content-type': 'application/json' }), schema, 99))?.[2]).toMatch(
      /^corpo: /,
    );
    // Sem corpo: JSON inválido (nunca passa sem validação).
    expect(
      msg(() =>
        parseBody({ body: undefined, headers: { 'content-type': 'application/json' } } as never, z.unknown(), 99),
      )?.[1],
    ).toBe('INVALID_JSON');
  });
});

describe('autenticação: bordas', () => {
  it('hash: formato e partes inválidas', async () => {
    expect(await verifySecret('x', 'scrypt$1$2$3$4')).toBe(false);
    expect(await verifySecret('x', 'outro$16384$8$1$c2FsdA==$aGFzaA==')).toBe(false);
    const ok = (await import('../src/lib/auth')).hashSecret('uma-senha-bem-longa');
    const parts = (await ok).split('$');
    parts[5] = Buffer.from('curto').toString('base64');
    expect(await verifySecret('uma-senha-bem-longa', parts.join('$'))).toBe(false);
  });

  it('cabeçalho Authorization: só "Bearer <jwt>" exato', async () => {
    const t = (await issueToken(TEST_CLIENT.id, TEST_CLIENT.secret))!.accessToken;
    expect((await verifyAuthorization(`  Bearer ${t}  `)).ok).toBe(true);
    expect((await verifyAuthorization(`xBearer ${t}`)).ok).toBe(false);
    expect((await verifyAuthorization(`Bearer ${t} extra`)).ok).toBe(false);
    expect((await verifyAuthorization(`bearer ${t}`)).ok).toBe(false);
  });

  it('token com cabeçalho JWT e todas as claims obrigatórias', async () => {
    const t = (await issueToken(TEST_CLIENT.id, TEST_CLIENT.secret))!.accessToken;
    expect(JSON.parse(Buffer.from(t.split('.')[0], 'base64url').toString())).toEqual({ alg: 'HS256', typ: 'JWT' });
    const key = new TextEncoder().encode(process.env.JWT_SIGNING_KEY);
    const semJti = await new SignJWT({ scope: 'pdf:create' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('vitrine')
      .setIssuer('html-pdf-qr-api')
      .setAudience('html-pdf-qr-api')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(key);
    expect((await verifyAuthorization(`Bearer ${semJti}`)).ok).toBe(false);
    const semScope = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('vitrine')
      .setIssuer('html-pdf-qr-api')
      .setAudience('html-pdf-qr-api')
      .setIssuedAt()
      .setExpirationTime('5m')
      .setJti('1')
      .sign(key);
    expect(await verifyAuthorization(`Bearer ${semScope}`, 'pdf:create')).toEqual({ ok: false, reason: 'forbidden' });
    expect(await verifyAuthorization(`Bearer ${semScope}`)).toEqual({ ok: true, clientId: 'vitrine', scopes: [] });
  });

  it('valida o formato do segredo (id, hash e chave)', async () => {
    const bad = async (clients: unknown, key = process.env.JWT_SIGNING_KEY) => {
      process.env.API_CLIENTS = JSON.stringify(clients);
      process.env.JWT_SIGNING_KEY = key;
      resetConfig();
      clearAuthCache();
      return loadAuthSecret().then(
        () => 'ok',
        (e: Error) => e.message,
      );
    };
    const key = process.env.JWT_SIGNING_KEY!;
    expect(await bad([{ id: 'ab', secretHash: 'scrypt$x' }])).not.toBe('ok');
    expect(await bad([{ id: 'x'.repeat(65), secretHash: 'scrypt$x' }])).not.toBe('ok');
    expect(await bad([{ id: 'cliente', secretHash: 'bcrypt$x' }])).not.toBe('ok');
    expect(await bad([{ id: 'cliente', secretHash: 'scrypt$x' }])).toBe('ok');
    expect(await bad([], 'curta')).toContain('pelo menos 32');
    process.env.JWT_SIGNING_KEY = key;
  });

  it('cache do segredo: 5 minutos', async () => {
    vi.useFakeTimers({ now: Date.now() });
    await loadAuthSecret();
    process.env.API_CLIENTS = '[]';
    resetConfig();
    expect((await loadAuthSecret()).clients.length).toBe(2);
    vi.setSystemTime(Date.now() + 4 * 60 * 1000);
    expect((await loadAuthSecret()).clients.length).toBe(2);
    vi.setSystemTime(Date.now() + 2 * 60 * 1000);
    expect((await loadAuthSecret()).clients.length).toBe(0);
  });

  it('Secrets Manager: lê o segredo, usa o cache se cair e 503 sem cache', async () => {
    process.env.AUTH_SECRET_ARN = 'arn:aws:secretsmanager:us-east-1:1:secret:x';
    resetConfig();
    clearAuthCache();
    const { SecretsManagerClient } = await import('@aws-sdk/client-secrets-manager');
    const send = vi.spyOn(SecretsManagerClient.prototype, 'send');
    send.mockRejectedValueOnce(new Error('fora do ar') as never);
    await expect(loadAuthSecret()).rejects.toMatchObject({ status: 503 });
    send.mockResolvedValueOnce({ SecretString: JSON.stringify({ signingKey: 'k'.repeat(40), clients: [] }) } as never);
    expect((await loadAuthSecret()).signingKey).toBe('k'.repeat(40));
    expect((send.mock.calls[1][0] as unknown as { input: unknown }).input).toEqual({
      SecretId: 'arn:aws:secretsmanager:us-east-1:1:secret:x',
    });
    vi.useFakeTimers({ now: Date.now() + 10 * 60 * 1000 });
    send.mockRejectedValueOnce(new Error('fora do ar') as never);
    expect((await loadAuthSecret()).signingKey).toBe('k'.repeat(40));
  });

  it('authorizer: resposta negada exata', async () => {
    const denied = { isAuthorized: false, context: { clientId: '', scopes: '' } };
    expect(await authorizer({ routeKey: 'GET /x', headers: {} } as never)).toEqual(denied);
    expect(await authorizer({ routeKey: 'POST /pdf', headers: { authorization: 'Bearer a.b.c' } } as never)).toEqual(
      denied,
    );
  });

  it('token: código e mensagem exatos para credencial errada', async () => {
    const r = parse(await token(event({ body: { clientId: 'nao-existe', clientSecret: 'x'.repeat(20) } })));
    expect(r.body).toEqual({ error: 'INVALID_CLIENT', message: 'Credenciais inválidas.', requestId: 'test' });
  });
});

describe('QR Code e armazenamento: bordas', () => {
  it('limites de tamanho, margem e cores', () => {
    const ok = (v: object) => qrRequestSchema.safeParse({ text: 'a', ...v }).success;
    expect([ok({ size: 127 }), ok({ size: 128 }), ok({ size: 1024 }), ok({ size: 1025 })]).toEqual([
      false,
      true,
      true,
      false,
    ]);
    expect([ok({ margin: -1 }), ok({ margin: 0 }), ok({ margin: 10 }), ok({ margin: 11 })]).toEqual([
      false,
      true,
      true,
      false,
    ]);
    for (const c of ['x#000000', '#0000000', '#00000g', '#000']) {
      expect([c, ok({ darkColor: c }), ok({ lightColor: c })]).toEqual([c, false, false]);
    }
    expect(ok({ darkColor: '#A1b2C3', lightColor: '#ffffff' })).toBe(true);
    expect(qrRequestSchema.parse({ text: 'a' })).toMatchObject({
      size: 350,
      margin: 2,
      darkColor: '#000000',
      lightColor: '#ffffff',
    });
  });

  it('repassa as opções para o gerador', async () => {
    const spy = vi.spyOn(QRCode, 'toBuffer');
    await generateQrPng(qrRequestSchema.parse({ text: 'oi', size: 200, margin: 1, errorCorrectionLevel: 'H' }));
    expect(spy).toHaveBeenCalledWith('oi', {
      type: 'png',
      width: 200,
      margin: 1,
      errorCorrectionLevel: 'H',
      color: { dark: '#000000', light: '#ffffff' },
    });
  });

  it('chave limitada a 64 caracteres do cliente e leitura só no formato certo', async () => {
    expect(buildKey('qrcodes', 'a'.repeat(80)).split('/')[1]).toHaveLength(64);
    expect(await readLocalFile('xqrcodes/a/2026-01-01/b.png')).toBeNull();
    expect(await readLocalFile('qrcodes/a/2026-01-01/b.pngx')).toBeNull();
  });

  it('S3: metadados do dono e link assinado do mesmo arquivo', async () => {
    process.env.STORAGE = 's3';
    process.env.FILES_BUCKET = 'bucket-teste';
    process.env.AWS_ACCESS_KEY_ID = 'x';
    process.env.AWS_SECRET_ACCESS_KEY = 'y';
    resetConfig();
    const { S3Client } = await import('@aws-sdk/client-s3');
    const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
    const key = 'qrcodes/vitrine/2026-01-01/a.png';
    await s3Storage.put(key, Buffer.from('png'), 'image/png', 'vitrine');
    const input = (send.mock.calls[0][0] as unknown as { input: Record<string, unknown> }).input;
    expect(input.Metadata).toEqual({ owner: 'vitrine' });
    expect(input.Key).toBe(key);
    const url = await s3Storage.url(key);
    expect(url).toContain(`/${key}?`);
    expect(url).toContain('bucket-teste');
  });
});
