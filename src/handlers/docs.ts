import { createHash } from 'node:crypto';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { handler, json } from '../lib/http';
import { buildOpenApi } from '../openapi';

// Documentação das rotas, gerada automaticamente:
//   GET /openapi.json  mapa OpenAPI 3.1 (montado a partir dos mesmos schemas que validam as rotas)
//   GET /docs          página interativa (Swagger UI) que lê o /openapi.json
// O Swagger UI vem do jsDelivr com versão fixa e hash de integridade (SRI).
const SWAGGER = 'https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0';
const CSS_SRI = 'sha384-z/AtSaOHGn5MJ5auAHXUypohywlIWLBZo1jeGmhdpVIbCnFhxAH92cwdV41oyINc';
const JS_SRI = 'sha384-fUpRgC19yPykTqzdrUbdAg8NTiu16NEKf9U12J+IJWCg8/1mEI8f2+PEIz60Wyd+';

const INIT =
  "window.ui = SwaggerUIBundle({ url: './openapi.json', dom_id: '#ui', deepLinking: true, persistAuthorization: false });";
const INIT_HASH = createHash('sha256').update(INIT).digest('base64');

// HTML fixo (nenhum dado do usuário entra na página).
// nosemgrep: html-in-template-string
const PAGE = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>HTML to PDF &amp; QR Code API: documentação</title>
<link rel="stylesheet" href="${SWAGGER}/swagger-ui.css" integrity="${CSS_SRI}" crossorigin="anonymous">
</head>
<body>
<div id="ui"></div>
<script src="${SWAGGER}/swagger-ui-bundle.js" integrity="${JS_SRI}" crossorigin="anonymous"></script>
<script>${INIT}</script>
</body>
</html>`;

const DOCS_CSP = [
  "default-src 'none'",
  `script-src https://cdn.jsdelivr.net 'sha256-${INIT_HASH}'`,
  "style-src https://cdn.jsdelivr.net 'unsafe-inline'",
  "img-src 'self' data: https://cdn.jsdelivr.net",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** Endereço público da API (para o botão "Try it out" chamar o ambiente certo). */
export function publicBaseUrl(event: APIGatewayProxyEventV2): string {
  const ctx = event.requestContext as { domainName?: string; stage?: string } | undefined;
  if (ctx?.domainName && !ctx.domainName.startsWith('localhost')) {
    const stage = ctx.stage && ctx.stage !== '$default' ? `/${ctx.stage}` : '';
    return `https://${ctx.domainName}${stage}`;
  }
  return process.env.PUBLIC_URL ?? 'http://localhost:3000';
}

export const openapi = handler(async (event, requestId) => json(200, buildOpenApi(publicBaseUrl(event)), requestId), {
  chaos: false,
});

export const page = handler(
  async () => ({
    statusCode: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'Content-Security-Policy': DOCS_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      'Referrer-Policy': 'no-referrer',
    },
    body: PAGE,
  }),
  { chaos: false },
);
