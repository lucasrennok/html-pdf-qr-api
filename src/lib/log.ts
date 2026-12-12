// Logs estruturados (JSON) para o CloudWatch. Regras:
// - nunca grava HTML, base64, tokens, senhas ou corpos de requisição;
// - textos longos são cortados (logs pequenos = busca rápida e custo baixo);
// - só campos simples (texto, número, booleano).
// Na Lambda, o nível mínimo também é filtrado pela AWS (ApplicationLogLevel no template).

type Value = string | number | boolean | null | undefined;
export type LogFields = Record<string, Value>;
type Level = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_TEXT = 200;
// Campos que nunca vão para o log, mesmo se alguém passar por engano.
const BLOCKED =
  /^(html|body|token|accesstoken|authorization|secret|clientsecret|password|signingkey|pdfbase64|pngbase64|data)$/i;
// Sequência longa só de caracteres de base64/JWT: provavelmente um arquivo ou token.
const LOOKS_LIKE_BLOB = /^[A-Za-z0-9+/=_.-]{120,}$/;

export function sanitize(fields: LogFields): LogFields {
  const out: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (BLOCKED.test(key)) {
      out[key] = '[omitido]';
    } else if (typeof value === 'string') {
      if (LOOKS_LIKE_BLOB.test(value)) out[key] = `[omitido: ${value.length} caracteres]`;
      else if (value.length > MAX_TEXT) out[key] = `${value.slice(0, MAX_TEXT)}…(+${value.length - MAX_TEXT})`;
      else out[key] = value;
    } else {
      out[key] = value;
    }
  }
  return out;
}

function currentLevel(): number {
  const env = (process.env.LOG_LEVEL ?? 'info').toLowerCase() as Level;
  return LEVELS[env] ?? LEVELS.info;
}

function write(level: Level, event: string, fields: LogFields = {}): void {
  if (LEVELS[level] < currentLevel()) return;
  const entry = { level, event, ...sanitize(fields) };
  // Objeto (não string): na Lambda com logs em JSON, cada campo vira pesquisável no CloudWatch Logs Insights.
  if (level === 'error') console.error(entry);
  else if (level === 'warn') console.warn(entry);
  else if (level === 'info') console.info(entry);
  else console.debug(entry);
}

export const log = {
  debug: (event: string, fields?: LogFields) => write('debug', event, fields),
  info: (event: string, fields?: LogFields) => write('info', event, fields),
  warn: (event: string, fields?: LogFields) => write('warn', event, fields),
  error: (event: string, fields?: LogFields) => write('error', event, fields),
};

/** Mensagem de erro curta para log (sem stack gigante nem dados do pedido). */
export function errorText(err: unknown): string {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}
