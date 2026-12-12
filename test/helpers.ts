import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';

export function event(opts: {
  body?: unknown;
  headers?: Record<string, string>;
  clientId?: string;
  raw?: string;
}): APIGatewayProxyEventV2 {
  return {
    headers: { 'content-type': 'application/json', ...opts.headers },
    body: opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
    isBase64Encoded: false,
    requestContext: {
      requestId: 'test',
      ...(opts.clientId ? { authorizer: { lambda: { clientId: opts.clientId } } } : {}),
    },
  } as unknown as APIGatewayProxyEventV2;
}

export function parse(result: unknown): {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, string>;
} {
  const r = result as APIGatewayProxyStructuredResultV2;
  return {
    status: r.statusCode ?? 0,
    body: JSON.parse(r.body ?? '{}') as Record<string, unknown>,
    headers: r.headers as Record<string, string>,
  };
}
