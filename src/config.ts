import * as z from './lib/z';

// Configuração lida das variáveis de ambiente (validada na inicialização).
// Na AWS os valores vêm do template.yaml; localmente, do arquivo .env.
const int = (min: number, max: number, def: number) =>
  z._default(z.coerce.number().check(z.int(), z.minimum(min), z.maximum(max)), def);
const bool = (def: 'true' | 'false') =>
  z.pipe(
    z._default(z.enum(['true', 'false']), def),
    z.transform((v) => v === 'true'),
  );

const schema = z.object({
  STAGE: z._default(z.enum(['local', 'dev', 'prod']), 'local'),
  AWS_REGION: z._default(z.string(), 'us-east-1'),
  LOG_LEVEL: z._default(z.enum(['debug', 'info', 'warn', 'error']), 'info'),
  // Segredo com a chave de assinatura dos tokens e os clientes autorizados.
  AUTH_SECRET_ARN: z.optional(z.string()),
  // Só para rodar localmente (em produção ficam no Secrets Manager).
  JWT_SIGNING_KEY: z.optional(z.string()),
  API_CLIENTS: z.optional(z.string()),
  JWT_ISSUER: z._default(z.string(), 'html-pdf-qr-api'),
  JWT_AUDIENCE: z._default(z.string(), 'html-pdf-qr-api'),
  TOKEN_TTL_SECONDS: int(60, 3600, 900),
  // Arquivos (PDFs e QR Codes): S3 na AWS, pasta local no desenvolvimento.
  STORAGE: z._default(z.enum(['s3', 'local']), 'local'),
  FILES_BUCKET: z.optional(z.string()),
  FILE_URL_TTL_SECONDS: int(60, 3600, 900),
  LOCAL_STORAGE_DIR: z._default(z.string(), '.data'),
  // Pedidos de PDF: tabela DynamoDB e fila SQS na AWS; memória no desenvolvimento.
  JOBS_TABLE: z.optional(z.string()),
  PDF_QUEUE_URL: z.optional(z.string()),
  JOB_TTL_DAYS: int(1, 90, 7),
  PUBLIC_URL: z._default(z.string(), 'http://localhost:3000'),
  PORT: int(1, 65535, 3000),
  // Caminho de um Chrome/Chromium instalado (local e CI). Na Lambda usa o @sparticuz/chromium.
  CHROMIUM_PATH: z.optional(z.string()),
  // Tamanho máximo do HTML aceito em POST /pdf, em KB. Padrão 1024 (1 MB); máximo 5120 (5 MB).
  // 5 MB é o teto seguro porque o pedido inteiro passa pelo API Gateway e entra na Lambda,
  // que aceita no máximo 6 MB por chamada. Na AWS vem do parâmetro MaxHtmlKilobytes.
  MAX_HTML_KB: int(1, 5120, 1024),
  // Limites de cada PDF (ajustáveis): tempo máximo para gerar e tamanho máximo do arquivo.
  // Na AWS vêm dos parâmetros PdfRenderTimeoutSeconds e PdfMaxMegabytes do template.yaml.
  PDF_RENDER_TIMEOUT_SECONDS: int(5, 840, 90),
  MAX_PDF_MB: int(1, 500, 50),
  // Engenharia do caos: injeta falhas e atrasos de propósito (nunca em prod).
  CHAOS_ENABLED: bool('false'),
  CHAOS_RATE: z._default(z.coerce.number().check(z.minimum(0), z.maximum(1)), 0),
  CHAOS_MODE: z._default(z.enum(['error', 'latency', 'mixed']), 'mixed'),
  CHAOS_LATENCY_MS: int(0, 20_000, 3000),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const config = schema.parse(env);
  if (config.STORAGE === 's3' && !config.FILES_BUCKET) {
    throw new Error('FILES_BUCKET é obrigatório quando STORAGE=s3.');
  }
  if (config.STAGE === 'prod') {
    // Trava de segurança: o caos nunca roda em produção, mesmo se configurado.
    config.CHAOS_ENABLED = false;
  }
  if (!config.AUTH_SECRET_ARN && !config.JWT_SIGNING_KEY) {
    throw new Error('Informe AUTH_SECRET_ARN (AWS) ou JWT_SIGNING_KEY e API_CLIENTS (local).');
  }
  return config;
}

let cached: Config | undefined;
export function config(): Config {
  cached ??= loadConfig();
  return cached;
}

/** Só para os testes: força a releitura do ambiente. */
export function resetConfig(): void {
  cached = undefined;
}
