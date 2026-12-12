import { toJSONSchema, type $ZodType } from 'zod/v4/core';
import * as z from './lib/z';
import { qrRequestSchema } from './services/qrcode';
import { pdfRequestSchema, tokenRequestSchema } from './services/schemas';

// Mapa da API (OpenAPI 3.1) gerado a partir dos mesmos schemas zod que validam as rotas:
// a documentação muda junto com o código. Servido em GET /openapi.json e em GET /docs (Swagger UI).
// Também é usado pelos testes de segurança (OWASP ZAP e Schemathesis).

const body = (schema: $ZodType) => toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
const out = (schema: $ZodType) => toJSONSchema(schema, { io: 'output', unrepresentable: 'any' });

const errorSchema = z.object({
  error: z.string().check(z.describe('Código do erro (ex.: VALIDATION_ERROR)')),
  message: z.string(),
  requestId: z.optional(z.string()),
});
const tokenResponse = z.object({
  accessToken: z.string(),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number().check(z.int(), z.describe('Segundos até expirar')),
  scope: z.string(),
});
const jobSubmitted = z.object({
  jobId: z.uuid(),
  status: z.literal('queued'),
  statusUrl: z.string().check(z.describe('Rota para consultar o pedido')),
});
const jobView = z.object({
  jobId: z.uuid(),
  status: z.enum(['queued', 'processing', 'done', 'failed']),
  createdAt: z.string(),
  updatedAt: z.string(),
  url: z.optional(z.string().check(z.describe('Link temporário do PDF (quando status = done)'))),
  expiresIn: z.optional(z.number().check(z.int())),
  bytes: z.optional(z.number().check(z.int())),
  errorCode: z.optional(z.string().check(z.describe('Motivo (quando status = failed)'))),
});
const qrResponse = z.object({
  key: z.string(),
  url: z.string().check(z.describe('Link temporário do PNG')),
  expiresIn: z.number().check(z.int()),
  pngBase64: z.optional(z.string()),
});
const health = z.object({ status: z.literal('ok'), stage: z.string() });

const content = (schema: $ZodType) => ({ 'application/json': { schema: out(schema) } });
const errors = (...codes: number[]) =>
  Object.fromEntries(
    codes.map((c) => [String(c), { description: ERROR_TEXT[c] ?? 'Erro', content: content(errorSchema) }]),
  );
const ERROR_TEXT: Record<number, string> = {
  400: 'Dados inválidos',
  401: 'Sem token ou credenciais inválidas',
  403: 'Token inválido, expirado ou sem permissão',
  404: 'Não encontrado',
  413: 'Corpo grande demais',
  415: 'Envie application/json',
  429: 'Limite de requisições atingido',
  503: 'Serviço temporariamente indisponível (tente de novo)',
};

export function buildOpenApi(serverUrl = 'http://localhost:3000') {
  return {
    openapi: '3.1.0',
    info: {
      title: 'HTML to PDF & QR Code API',
      version: '4.0.0',
      description: [
        'Gera PDFs a partir de HTML (em segundo plano) e QR Codes. Os arquivos ficam no S3 e saem por links temporários.',
        '',
        '**Como usar:** 1) `POST /auth/token` com o id e a senha do cliente; 2) clique em **Authorize** e cole o',
        '`accessToken`; 3) chame as rotas. O token vale 15 minutos.',
        '',
        '**PDF:** `POST /pdf` responde na hora com um `jobId`; consulte `GET /pdf/{jobId}` até `status = done` e baixe',
        'pelo `url`.',
      ].join('\n'),
    },
    servers: [{ url: serverUrl }],
    tags: [
      { name: 'Autenticação' },
      { name: 'PDF', description: 'Assíncrono: pedido, fila (SQS) e consulta' },
      { name: 'QR Code' },
      { name: 'Situação' },
    ],
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    },
    paths: {
      '/health': {
        get: {
          tags: ['Situação'],
          summary: 'Situação da API',
          responses: { '200': { description: 'OK', content: content(health) } },
        },
      },
      '/auth/token': {
        post: {
          tags: ['Autenticação'],
          summary: 'Gera um token de acesso (expira em minutos)',
          requestBody: { required: true, content: { 'application/json': { schema: body(tokenRequestSchema) } } },
          responses: {
            '200': { description: 'Token emitido', content: content(tokenResponse) },
            ...errors(400, 401, 413, 415, 429, 503),
          },
        },
      },
      '/pdf': {
        post: {
          tags: ['PDF'],
          summary: 'Pede um PDF a partir de HTML (gerado em segundo plano)',
          description: 'Responde 202 com o jobId. O HTML não carrega recursos externos nem executa JavaScript.',
          security: [{ bearer: [] }],
          requestBody: { required: true, content: { 'application/json': { schema: body(pdfRequestSchema) } } },
          responses: {
            '202': {
              description: 'Pedido registrado',
              headers: { Location: { description: 'Rota de consulta', schema: { type: 'string' } } },
              content: content(jobSubmitted),
            },
            ...errors(400, 401, 403, 413, 415, 429, 503),
          },
        },
      },
      '/pdf/{jobId}': {
        get: {
          tags: ['PDF'],
          summary: 'Situação do pedido de PDF (e o link quando pronto)',
          security: [{ bearer: [] }],
          parameters: [{ name: 'jobId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
          responses: {
            '200': { description: 'Situação do pedido', content: content(jobView) },
            ...errors(400, 401, 403, 404, 429, 503),
          },
        },
      },
      '/qrcode': {
        post: {
          tags: ['QR Code'],
          summary: 'Gera um QR Code, salva no S3 e devolve um link temporário',
          security: [{ bearer: [] }],
          requestBody: { required: true, content: { 'application/json': { schema: body(qrRequestSchema) } } },
          responses: {
            '201': { description: 'QR Code criado', content: content(qrResponse) },
            ...errors(400, 401, 403, 413, 415, 429, 503),
          },
        },
      },
    },
  };
}
