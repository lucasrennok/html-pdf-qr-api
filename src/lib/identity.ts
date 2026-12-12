import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { HttpError } from './http';

/** Cliente autenticado, preenchido pelo authorizer do API Gateway. */
export function clientIdFrom(event: APIGatewayProxyEventV2): string {
  const ctx = (event.requestContext as { authorizer?: { lambda?: { clientId?: string } } }).authorizer;
  const clientId = ctx?.lambda?.clientId;
  // Defesa em profundidade: sem authorizer, a rota não responde.
  if (!clientId) throw new HttpError(401, 'UNAUTHORIZED', 'Token ausente ou inválido.');
  return clientId;
}
