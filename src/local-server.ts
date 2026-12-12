// Servidor HTTP só para desenvolvimento e testes (E2E e DAST no CI): imita o API Gateway
// (authorizer antes de cada rota protegida) e a fila SQS (o PDF é gerado logo depois do pedido).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2, APIGatewayRequestAuthorizerEventV2 } from 'aws-lambda';
import { randomUUID } from 'node:crypto';
import { config } from './config';
import { main as authorizer } from './handlers/authorizer';
import { openapi, page as docsPage } from './handlers/docs';
import { main as health } from './handlers/health';
import { main as pdf } from './handlers/pdf';
import { main as pdfStatus } from './handlers/pdf-status';
import { main as qrcode } from './handlers/qrcode';
import { main as token } from './handlers/token';
import { json } from './lib/http';
import { errorText, log } from './lib/log';
import { setLocalProcessor } from './services/queue';
import { readLocalFile } from './services/storage';

type Handler = (event: APIGatewayProxyEventV2) => Promise<APIGatewayProxyResultV2>;
interface Route {
  method: string;
  path: RegExp;
  routeKey: string;
  fn: Handler;
  auth: boolean;
  params?: string[];
}
const ROUTES: Route[] = [
  { method: 'GET', path: /^\/health$/, routeKey: 'GET /health', fn: health, auth: false },
  { method: 'GET', path: /^\/openapi\.json$/, routeKey: 'GET /openapi.json', fn: openapi, auth: false },
  { method: 'GET', path: /^\/docs$/, routeKey: 'GET /docs', fn: docsPage, auth: false },
  { method: 'POST', path: /^\/auth\/token$/, routeKey: 'POST /auth/token', fn: token, auth: false },
  { method: 'POST', path: /^\/pdf$/, routeKey: 'POST /pdf', fn: pdf, auth: true },
  {
    method: 'GET',
    path: /^\/pdf\/([^/]+)$/,
    routeKey: 'GET /pdf/{jobId}',
    fn: pdfStatus,
    auth: true,
    params: ['jobId'],
  },
  { method: 'POST', path: /^\/qrcode$/, routeKey: 'POST /qrcode', fn: qrcode, auth: true },
];
const MAX_BODY = 6 * 1024 * 1024;

async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function send(res: ServerResponse, result: APIGatewayProxyResultV2): void {
  const r = typeof result === 'string' ? { statusCode: 200, body: result } : result;
  res.writeHead(r.statusCode ?? 200, r.headers as Record<string, string>);
  res.end(r.body ?? '');
}

function headersOf(req: IncomingMessage): Record<string, string> {
  return Object.fromEntries(
    Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(',') : (v ?? '')]),
  );
}

export function createLocalServer(): Server {
  // Fila local: o pedido de PDF é processado no mesmo processo, logo depois de aceito.
  setLocalProcessor(async (jobId) => {
    const { processPdfJob } = await import('./services/pdf-worker');
    await processPdfJob(jobId);
  });

  return createServer((req, res) => {
    void (async () => {
      // nosemgrep: regex_dos -- só monta a URL da requisição (sem expressão regular do usuário)
      const url = new URL(req.url ?? '/', 'http://localhost');
      const method = req.method ?? 'GET';
      const requestId = randomUUID();

      if (method === 'GET' && url.pathname.startsWith('/local-files/')) {
        const key = decodeURIComponent(url.pathname.slice('/local-files/'.length));
        const file = await readLocalFile(key);
        if (!file) return send(res, json(404, { error: 'NOT_FOUND', message: 'Arquivo não encontrado.' }));
        const type = key.endsWith('.pdf') ? 'application/pdf' : 'image/png';
        res.writeHead(200, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
        return res.end(file);
      }

      const sameP = ROUTES.filter((r) => r.path.test(url.pathname));
      const route = sameP.find((r) => r.method === method);
      if (!route) {
        return send(
          res,
          json(sameP.length ? 405 : 404, {
            error: sameP.length ? 'METHOD_NOT_ALLOWED' : 'NOT_FOUND',
            message: sameP.length ? 'Método não permitido.' : 'Rota não encontrada.',
            requestId,
          }),
        );
      }
      const match = route.path.exec(url.pathname);
      const pathParameters = Object.fromEntries((route.params ?? []).map((p, i) => [p, match?.[i + 1] ?? '']));

      const body = await readBody(req);
      if (body === null) {
        return send(res, json(413, { error: 'PAYLOAD_TOO_LARGE', message: 'Corpo grande demais.', requestId }));
      }
      const headers = headersOf(req);
      const event = {
        version: '2.0',
        routeKey: route.routeKey,
        rawPath: url.pathname,
        rawQueryString: url.search.slice(1),
        headers,
        pathParameters,
        body: body.toString('utf8'),
        isBase64Encoded: false,
        requestContext: { requestId, http: { method, path: url.pathname } },
      } as unknown as APIGatewayProxyEventV2;

      if (route.auth) {
        const auth = await authorizer({
          type: 'REQUEST',
          routeKey: route.routeKey,
          headers,
        } as unknown as APIGatewayRequestAuthorizerEventV2);
        // Igual ao API Gateway: sem token, 401; token recusado, 403.
        if (!auth.isAuthorized) {
          const missing = !headers.authorization;
          return send(
            res,
            json(missing ? 401 : 403, {
              error: missing ? 'UNAUTHORIZED' : 'FORBIDDEN',
              message: missing ? 'Token ausente.' : 'Token inválido, expirado ou sem permissão.',
              requestId,
            }),
          );
        }
        (event.requestContext as unknown as { authorizer: unknown }).authorizer = { lambda: auth.context };
      }
      send(res, await route.fn(event));
    })().catch((err: unknown) => {
      log.error('local_server_error', { error: errorText(err) });
      send(res, json(500, { error: 'INTERNAL_ERROR', message: 'Erro interno.' }));
    });
  });
}

// Executado diretamente (npm run dev / container local).
if (require.main === module) {
  const server = createLocalServer();
  const port = config().PORT;
  server.listen(port, '0.0.0.0', () => log.info('local_server_started', { url: `http://localhost:${port}` }));
  const stop = () => {
    server.close();
    void import('./services/pdf').then((m) => m.closeBrowser());
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
