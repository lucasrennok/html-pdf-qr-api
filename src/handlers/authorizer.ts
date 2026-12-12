import type { APIGatewayRequestAuthorizerEventV2, APIGatewaySimpleAuthorizerWithContextResult } from 'aws-lambda';
import { ROUTE_SCOPES, verifyAuthorization } from '../lib/auth';
import { errorText, log } from '../lib/log';

export interface AuthContext {
  clientId: string;
  scopes: string;
}

// Lambda authorizer do API Gateway (HTTP API, respostas simples).
// Roda antes de toda rota protegida: confere o token, a validade e a permissão da rota.
export async function main(
  event: APIGatewayRequestAuthorizerEventV2,
): Promise<APIGatewaySimpleAuthorizerWithContextResult<AuthContext>> {
  const required = ROUTE_SCOPES[event.routeKey];
  // Rota protegida sem permissão mapeada: nega por padrão.
  if (!required) return { isAuthorized: false, context: { clientId: '', scopes: '' } };
  const header = event.headers?.authorization ?? event.headers?.Authorization;
  let result: Awaited<ReturnType<typeof verifyAuthorization>>;
  try {
    result = await verifyAuthorization(header, required);
  } catch (err) {
    // Sem conseguir conferir o token, nega (falha fechada) e registra.
    // Stryker disable next-line all: conteúdo do log, não é regra
    log.error('authorizer_failure', { route: event.routeKey, error: errorText(err) });
    return { isAuthorized: false, context: { clientId: '', scopes: '' } };
  }
  if (!result.ok) {
    // Stryker disable next-line all: conteúdo do log, não é regra
    log.info('auth_denied', { route: event.routeKey, reason: result.reason });
    return { isAuthorized: false, context: { clientId: '', scopes: '' } };
  }
  return { isAuthorized: true, context: { clientId: result.clientId, scopes: result.scopes.join(' ') } };
}
