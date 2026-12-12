import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { errors, jwtVerify, SignJWT } from 'jose';
import * as z from './z';
import { config } from '../config';
import { unavailable } from './http';

const scryptAsync = promisify(scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

// Permissões que cada rota exige. O token traz as permissões do cliente.
export const SCOPES = ['pdf:create', 'qrcode:create'] as const;
export type Scope = (typeof SCOPES)[number];

const clientSchema = z.object({
  id: z.string().check(z.regex(/^[\w-]{3,64}$/)),
  secretHash: z.string().check(z.startsWith('scrypt$')),
  scopes: z._default(z.array(z.enum(SCOPES)), () => [...SCOPES]),
});
const authSecretSchema = z.object({
  signingKey: z.string().check(z.minLength(32, 'a chave de assinatura precisa de pelo menos 32 caracteres')),
  clients: z._default(z.array(clientSchema), () => []),
});
export type AuthSecret = z.infer<typeof authSecretSchema>;

// ---------------------------------------------------------------------------
// Senha dos clientes: guardada só como hash scrypt (nunca o valor original).
// ---------------------------------------------------------------------------
const N = 16384;
const R = 8;
const P = 1;
const KEY_LEN = 32;

export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(secret, salt, KEY_LEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, salt, expected] = parts;
  const expectedBuf = Buffer.from(expected, 'base64');
  const actual = await scryptAsync(secret, Buffer.from(salt, 'base64'), expectedBuf.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return actual.length === expectedBuf.length && timingSafeEqual(actual, expectedBuf);
}

// Hash de referência para comparar quando o cliente não existe: o tempo de
// resposta fica igual e não revela quais clientes existem.
let dummyHash: Promise<string> | undefined;

// ---------------------------------------------------------------------------
// Segredo (Secrets Manager na AWS; variáveis de ambiente localmente), com cache.
// ---------------------------------------------------------------------------
let secretCache: { value: AuthSecret; at: number } | undefined;
const CACHE_MS = 5 * 60 * 1000;
let sm: SecretsManagerClient | undefined;

export async function loadAuthSecret(): Promise<AuthSecret> {
  if (secretCache && Date.now() - secretCache.at < CACHE_MS) return secretCache.value;
  const cfg = config();
  let raw: unknown;
  if (cfg.AUTH_SECRET_ARN) {
    // Novas tentativas automáticas com espera crescente (adaptive) antes de desistir.
    sm ??= new SecretsManagerClient({ region: cfg.AWS_REGION, maxAttempts: 3, retryMode: 'adaptive' });
    try {
      const out = await sm.send(new GetSecretValueCommand({ SecretId: cfg.AUTH_SECRET_ARN }));
      raw = JSON.parse(out.SecretString ?? '{}');
    } catch (err) {
      // Se o segredo já foi lido antes, segue com a cópia em cache (degradação controlada).
      if (secretCache) return secretCache.value;
      throw unavailable('secretsmanager', err);
    }
  } else {
    raw = { signingKey: cfg.JWT_SIGNING_KEY, clients: JSON.parse(cfg.API_CLIENTS ?? '[]') };
  }
  const value = authSecretSchema.parse(raw);
  secretCache = { value, at: Date.now() };
  return value;
}

export function clearAuthCache(): void {
  secretCache = undefined;
}

// ---------------------------------------------------------------------------
// Tokens (JWT HS256) com prazo de validade.
// ---------------------------------------------------------------------------
export interface IssuedToken {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  scope: string;
}

export async function issueToken(clientId: string, clientSecret: string): Promise<IssuedToken | null> {
  const secret = await loadAuthSecret();
  const client = secret.clients.find((c) => c.id === clientId);
  dummyHash ??= hashSecret(randomUUID());
  const ok = await verifySecret(clientSecret, client?.secretHash ?? (await dummyHash));
  if (!client || !ok) return null;

  const cfg = config();
  const scope = client.scopes.join(' ');
  const accessToken = await new SignJWT({ scope })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(client.id)
    .setIssuer(cfg.JWT_ISSUER)
    .setAudience(cfg.JWT_AUDIENCE)
    .setIssuedAt()
    .setNotBefore('0s')
    .setExpirationTime(`${cfg.TOKEN_TTL_SECONDS}s`)
    .setJti(randomUUID())
    .sign(new TextEncoder().encode(secret.signingKey));
  return { accessToken, tokenType: 'Bearer', expiresIn: cfg.TOKEN_TTL_SECONDS, scope };
}

export type VerifyResult =
  | { ok: true; clientId: string; scopes: string[] }
  | { ok: false; reason: 'missing' | 'expired' | 'invalid' | 'forbidden' };

/** Confere o cabeçalho Authorization e a permissão exigida pela rota. */
export async function verifyAuthorization(header: string | undefined, required?: Scope): Promise<VerifyResult> {
  const match = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(header?.trim() ?? '');
  if (!match) return { ok: false, reason: 'missing' };
  const cfg = config();
  const secret = await loadAuthSecret();
  try {
    const { payload } = await jwtVerify(match[1], new TextEncoder().encode(secret.signingKey), {
      algorithms: ['HS256'],
      issuer: cfg.JWT_ISSUER,
      audience: cfg.JWT_AUDIENCE,
      requiredClaims: ['sub', 'exp', 'iat', 'jti'],
      maxTokenAge: `${cfg.TOKEN_TTL_SECONDS}s`,
      clockTolerance: 5,
    });
    const scopes = typeof payload.scope === 'string' ? payload.scope.split(' ') : [];
    if (required && !scopes.includes(required)) return { ok: false, reason: 'forbidden' };
    return { ok: true, clientId: String(payload.sub), scopes };
  } catch (err) {
    if (err instanceof errors.JWTExpired) return { ok: false, reason: 'expired' };
    return { ok: false, reason: 'invalid' };
  }
}

/** Qual permissão cada rota protegida exige (chave no formato do API Gateway). */
export const ROUTE_SCOPES: Record<string, Scope> = {
  'POST /pdf': 'pdf:create',
  'GET /pdf/{jobId}': 'pdf:create',
  'POST /qrcode': 'qrcode:create',
};
