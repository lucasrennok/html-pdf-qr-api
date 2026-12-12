import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from 'aws-lambda';
import type * as z from './z';
import { errorText, log } from './log';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const SECURITY_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
};

export function json(status: number, body: unknown, requestId?: string): APIGatewayProxyResultV2 {
  return {
    statusCode: status,
    headers: { ...SECURITY_HEADERS, ...(requestId ? { 'X-Request-Id': requestId } : {}) },
    body: JSON.stringify(body),
  };
}

export function errorResponse(err: unknown, requestId?: string): APIGatewayProxyResultV2 {
  if (err instanceof HttpError) {
    const res = json(err.status, { error: err.code, message: err.message, requestId }, requestId);
    // Falha temporária: o cliente sabe que pode tentar de novo e quando.
    if (err.status === 503 && typeof res !== 'string') res.headers = { ...res.headers, 'Retry-After': '2' };
    return res;
  }
  // Erro inesperado: registra o detalhe (curto) no log e devolve uma mensagem genérica.
  // Stryker disable next-line all: conteúdo do log, não é regra
  log.error('unhandled_error', { requestId, error: errorText(err) });
  return json(500, { error: 'INTERNAL_ERROR', message: 'Erro interno.', requestId }, requestId);
}

/** Lê e valida o corpo JSON, com limite de tamanho. */
export function parseBody<T>(event: APIGatewayProxyEventV2, schema: z.ZodMiniType<T>, maxBytes: number): T {
  const contentType = event.headers?.['content-type'] ?? event.headers?.['Content-Type'] ?? '';
  if (!contentType.toLowerCase().startsWith('application/json')) {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Envie o corpo como application/json.');
  }
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64') : Buffer.from(event.body ?? '', 'utf8');
  if (raw.byteLength > maxBytes) {
    throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `O corpo passa do limite de ${maxBytes} bytes.`);
  }
  let data: unknown;
  try {
    data = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'O corpo não é um JSON válido.');
  }
  const result = schema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue?.path.join('.') || 'corpo';
    throw new HttpError(400, 'VALIDATION_ERROR', `${where}: ${issue?.message ?? 'inválido'}`);
  }
  return result.data;
}

/** Erro de um serviço da AWS (S3, SQS, DynamoDB, Secrets Manager) vira 503: temporário. */
export function unavailable(service: string, err: unknown): HttpError {
  // Stryker disable next-line all: conteúdo do log, não é regra
  log.error('dependency_failure', { service, error: errorText(err) });
  return new HttpError(503, 'SERVICE_UNAVAILABLE', 'Serviço temporariamente indisponível. Tente de novo.');
}

/** Envolve um handler: erros viram resposta JSON padronizada, registra a duração e passa pelo caos (se ligado). */
export function handler(
  fn: (event: APIGatewayProxyEventV2, requestId: string) => Promise<APIGatewayProxyResultV2>,
  options: { chaos?: boolean } = {},
): (event: APIGatewayProxyEventV2) => Promise<APIGatewayProxyResultV2> {
  return async (event) => {
    const requestId = event.requestContext?.requestId ?? 'local';
    const started = Date.now();
    let result: APIGatewayProxyResultV2;
    try {
      if (options.chaos !== false) {
        const { maybeInjectChaos } = await import('./chaos');
        await maybeInjectChaos(event.routeKey ?? 'local');
      }
      result = await fn(event, requestId);
    } catch (err) {
      result = errorResponse(err, requestId);
    }
    const status = typeof result === 'string' ? 200 : (result.statusCode ?? 200);
    // Uma linha por requisição: rota, status e duração (sem corpo nem cabeçalhos).
    // Stryker disable next-line all: conteúdo do log, não é regra
    log.info('request', { requestId, route: event.routeKey, status, durationMs: Date.now() - started });
    return result;
  };
}
