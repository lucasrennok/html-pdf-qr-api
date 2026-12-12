import { SignJWT } from 'jose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetConfig } from '../src/config';
import { clearAuthCache, hashSecret, issueToken, verifyAuthorization, verifySecret } from '../src/lib/auth';
import { main as authorizer } from '../src/handlers/authorizer';
import { QR_ONLY_CLIENT, TEST_CLIENT } from './setup';

const key = () => new TextEncoder().encode(process.env.JWT_SIGNING_KEY);
const authEvent = (routeKey: string, authorization?: string) =>
  ({ routeKey, headers: authorization ? { authorization } : {} }) as never;

beforeEach(() => {
  resetConfig();
  clearAuthCache();
  vi.useRealTimers();
});

describe('senhas dos clientes', () => {
  it('confere o hash scrypt', async () => {
    const hash = await hashSecret('uma-senha-bem-longa');
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(await verifySecret('uma-senha-bem-longa', hash)).toBe(true);
    expect(await verifySecret('outra-senha-qualquer', hash)).toBe(false);
    expect(await verifySecret('x', 'bcrypt$1$2')).toBe(false);
  });
});

describe('tokens', () => {
  it('emite token com validade e permissões', async () => {
    const t = await issueToken(TEST_CLIENT.id, TEST_CLIENT.secret);
    expect(t).toMatchObject({ tokenType: 'Bearer', expiresIn: 900, scope: 'pdf:create qrcode:create' });
    const ok = await verifyAuthorization(`Bearer ${t!.accessToken}`, 'pdf:create');
    expect(ok).toEqual({ ok: true, clientId: 'vitrine', scopes: ['pdf:create', 'qrcode:create'] });
  });

  it('recusa cliente inexistente e senha errada', async () => {
    expect(await issueToken('nao-existe', TEST_CLIENT.secret)).toBeNull();
    expect(await issueToken(TEST_CLIENT.id, 'senha-errada-com-tamanho')).toBeNull();
  });

  it('recusa token expirado', async () => {
    const t = await issueToken(TEST_CLIENT.id, TEST_CLIENT.secret);
    vi.useFakeTimers({ now: Date.now() + 16 * 60 * 1000 });
    expect(await verifyAuthorization(`Bearer ${t!.accessToken}`, 'pdf:create')).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('recusa token adulterado, de outro emissor ou sem Bearer', async () => {
    const t = (await issueToken(TEST_CLIENT.id, TEST_CLIENT.secret))!.accessToken;
    const [h, p, s] = t.split('.');
    const forged = `${h}.${Buffer.from(JSON.stringify({ sub: 'x', scope: 'pdf:create' })).toString('base64url')}.${s}`;
    expect((await verifyAuthorization(`Bearer ${forged}`)).ok).toBe(false);
    expect((await verifyAuthorization(t)).ok).toBe(false);
    expect(await verifyAuthorization(undefined)).toEqual({ ok: false, reason: 'missing' });
    expect((await verifyAuthorization(`Bearer ${h}.${p}.`)).ok).toBe(false);

    const otherIssuer = await new SignJWT({ scope: 'pdf:create' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('vitrine')
      .setIssuer('outro')
      .setAudience('html-pdf-qr-api')
      .setIssuedAt()
      .setExpirationTime('5m')
      .setJti('1')
      .sign(key());
    expect(await verifyAuthorization(`Bearer ${otherIssuer}`)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('recusa token sem a permissão da rota', async () => {
    const t = (await issueToken(QR_ONLY_CLIENT.id, QR_ONLY_CLIENT.secret))!.accessToken;
    expect(await verifyAuthorization(`Bearer ${t}`, 'pdf:create')).toEqual({ ok: false, reason: 'forbidden' });
    expect((await verifyAuthorization(`Bearer ${t}`, 'qrcode:create')).ok).toBe(true);
  });
});

describe('authorizer do API Gateway', () => {
  it('libera rota com token e permissão certos', async () => {
    const t = (await issueToken(TEST_CLIENT.id, TEST_CLIENT.secret))!.accessToken;
    expect(await authorizer(authEvent('POST /pdf', `Bearer ${t}`))).toEqual({
      isAuthorized: true,
      context: { clientId: 'vitrine', scopes: 'pdf:create qrcode:create' },
    });
  });

  it('nega sem token, com permissão errada e em rota não mapeada', async () => {
    const qrOnly = (await issueToken(QR_ONLY_CLIENT.id, QR_ONLY_CLIENT.secret))!.accessToken;
    expect((await authorizer(authEvent('POST /pdf'))).isAuthorized).toBe(false);
    expect((await authorizer(authEvent('POST /pdf', `Bearer ${qrOnly}`))).isAuthorized).toBe(false);
    expect((await authorizer(authEvent('DELETE /tudo', `Bearer ${qrOnly}`))).isAuthorized).toBe(false);
  });
});
