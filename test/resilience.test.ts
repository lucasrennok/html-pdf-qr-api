import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetConfig, loadConfig } from '../src/config';
import { maybeInjectChaos } from '../src/lib/chaos';
import { main as health } from '../src/handlers/health';
import { main as qrcode } from '../src/handlers/qrcode';
import { main as authorizer } from '../src/handlers/authorizer';
import * as auth from '../src/lib/auth';
import { s3Storage } from '../src/services/storage';
import { event, parse } from './helpers';

function withEnv(env: Record<string, string>) {
  Object.assign(process.env, env);
  resetConfig();
}

afterEach(() => {
  for (const k of ['CHAOS_ENABLED', 'CHAOS_RATE', 'CHAOS_MODE', 'CHAOS_LATENCY_MS', 'STAGE', 'STORAGE', 'FILES_BUCKET'])
    delete process.env[k];
  process.env.STAGE = 'local';
  process.env.STORAGE = 'local';
  resetConfig();
  vi.restoreAllMocks();
});

describe('engenharia do caos', () => {
  it('desligado: não interfere', async () => {
    await expect(maybeInjectChaos('POST /qrcode')).resolves.toBeUndefined();
  });

  it('modo erro: responde 503 com Retry-After', async () => {
    withEnv({ CHAOS_ENABLED: 'true', CHAOS_RATE: '1', CHAOS_MODE: 'error' });
    const r = parse(await qrcode(event({ clientId: 'vitrine', body: { text: 'a' } })));
    expect(r.status).toBe(503);
    expect(r.body.error).toBe('CHAOS_INJECTED');
    expect(r.headers['Retry-After']).toBe('2');
  });

  it('modo atraso: responde normalmente, só mais devagar', async () => {
    withEnv({ CHAOS_ENABLED: 'true', CHAOS_RATE: '1', CHAOS_MODE: 'latency', CHAOS_LATENCY_MS: '150' });
    const start = Date.now();
    const r = parse(await qrcode(event({ clientId: 'vitrine', body: { text: 'a' } })));
    expect(r.status).toBe(201);
    expect(Date.now() - start).toBeGreaterThanOrEqual(140);
  });

  it('o health nunca sofre caos', async () => {
    withEnv({ CHAOS_ENABLED: 'true', CHAOS_RATE: '1', CHAOS_MODE: 'error' });
    expect(parse(await health(event({}))).status).toBe(200);
  });

  it('trava: em prod o caos fica desligado mesmo configurado', () => {
    const cfg = loadConfig({ STAGE: 'prod', CHAOS_ENABLED: 'true', CHAOS_RATE: '1', JWT_SIGNING_KEY: 'k'.repeat(40) });
    expect(cfg.CHAOS_ENABLED).toBe(false);
  });
});

describe('falhas da AWS', () => {
  it('S3 fora do ar vira 503 (temporário), sem detalhes internos', async () => {
    withEnv({ STORAGE: 's3', FILES_BUCKET: 'bucket-de-teste', AWS_ACCESS_KEY_ID: 'x', AWS_SECRET_ACCESS_KEY: 'y' });
    const { S3Client } = await import('@aws-sdk/client-s3');
    vi.spyOn(S3Client.prototype, 'send').mockRejectedValue(new Error('ServiceUnavailable: interno'));
    const r = parse(await qrcode(event({ clientId: 'vitrine', body: { text: 'a' } })));
    expect(r.status).toBe(503);
    expect(r.body.error).toBe('SERVICE_UNAVAILABLE');
    expect(JSON.stringify(r.body)).not.toContain('interno');
  });

  it('S3 grava com criptografia e devolve link assinado que expira', async () => {
    withEnv({ STORAGE: 's3', FILES_BUCKET: 'bucket-de-teste', AWS_ACCESS_KEY_ID: 'x', AWS_SECRET_ACCESS_KEY: 'y' });
    const { S3Client } = await import('@aws-sdk/client-s3');
    const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
    await s3Storage.put('qrcodes/vitrine/2026-01-01/a.png', Buffer.from('png'), 'image/png', 'vitrine');
    const input = (send.mock.calls[0][0] as unknown as { input: Record<string, unknown> }).input;
    expect(input).toMatchObject({
      Bucket: 'bucket-de-teste',
      ContentType: 'image/png',
      ServerSideEncryption: 'AES256',
    });
    expect(await s3Storage.url('qrcodes/vitrine/2026-01-01/a.png')).toContain('X-Amz-Expires=900');
  });

  it('authorizer nega (falha fechada) se não conseguir conferir o token', async () => {
    vi.spyOn(auth, 'verifyAuthorization').mockRejectedValue(new Error('segredo indisponível'));
    const r = await authorizer({ routeKey: 'POST /pdf', headers: { authorization: 'Bearer a.b.c' } } as never);
    expect(r.isAuthorized).toBe(false);
  });
});
