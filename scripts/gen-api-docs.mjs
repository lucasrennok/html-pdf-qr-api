// Gera docs/api.md a partir do OpenAPI (que por sua vez sai dos schemas zod das rotas).
// Uso: npm run docs:api   (o CI confere se o arquivo está atualizado)
import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const tmp = 'node_modules/.cache/openapi-docs.mjs';
await build({
  entryPoints: ['src/openapi.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: tmp,
  logLevel: 'silent',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
const { buildOpenApi } = await import(pathToFileURL(resolve(tmp)).href);
const doc = buildOpenApi('https://<api>');

const esc = (t) =>
  String(t ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, ' ');
function limits(p) {
  const l = [];
  if (p.minLength !== undefined) l.push(`mín. ${p.minLength} caracteres`);
  if (p.maxLength !== undefined) l.push(`máx. ${p.maxLength} caracteres`);
  // Os limites de "inteiro seguro" do JavaScript não interessam a quem lê a documentação.
  if (p.minimum !== undefined && Math.abs(p.minimum) < Number.MAX_SAFE_INTEGER) l.push(`mín. ${p.minimum}`);
  if (p.maximum !== undefined && Math.abs(p.maximum) < Number.MAX_SAFE_INTEGER) l.push(`máx. ${p.maximum}`);
  if (p.const !== undefined) l.push(`sempre \`${p.const}\``);
  if (p.pattern && !p.format) l.push(`formato \`${p.pattern}\``);
  if (p.enum) l.push(p.enum.map((v) => `\`${v}\``).join(', '));
  if (p.format) l.push(p.format);
  return l.join('; ');
}
function type(p) {
  return p.type ?? (p.enum ? 'string' : p.const !== undefined ? 'const' : 'any');
}
function fields(schema) {
  const req = new Set(schema.required ?? []);
  const rows = Object.entries(schema.properties ?? {}).map(
    ([name, p]) =>
      `| \`${name}\` | ${type(p)} | ${req.has(name) ? 'sim' : 'não'} | ${p.default !== undefined ? `\`${JSON.stringify(p.default)}\`` : ''} | ${esc(limits(p))} | ${esc(p.description)} |`,
  );
  return [
    '| Campo | Tipo | Obrigatório | Padrão | Regras | Descrição |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
  ].join('\n');
}

const lines = [
  '# Rotas da API',
  '',
  '> Gerado automaticamente por `npm run docs:api` a partir dos schemas das rotas. Não edite à mão.',
  '> Versão interativa: `GET /docs` (Swagger UI) e o mapa completo em `GET /openapi.json`.',
  '',
  doc.info.description,
  '',
];
for (const [path, methods] of Object.entries(doc.paths)) {
  for (const [method, op] of Object.entries(methods)) {
    lines.push(
      `## ${method.toUpperCase()} \`${path}\``,
      '',
      `${op.summary}.${op.description ? ` ${op.description}` : ''}`,
      '',
    );
    lines.push(`**Autenticação:** ${op.security ? 'token (`Authorization: Bearer <accessToken>`)' : 'pública'}`, '');
    for (const p of op.parameters ?? [])
      lines.push(`**Parâmetro** \`${p.name}\` (${p.in}): ${p.schema.format ?? p.schema.type}`, '');
    const body = op.requestBody?.content?.['application/json']?.schema;
    if (body) lines.push('**Corpo (JSON):**', '', fields(body), '');
    lines.push('**Respostas:**', '', '| Status | Descrição |', '| --- | --- |');
    for (const [code, r] of Object.entries(op.responses)) lines.push(`| ${code} | ${esc(r.description)} |`);
    const ok = Object.entries(op.responses).find(([c]) => c.startsWith('2'))?.[1]?.content?.['application/json']
      ?.schema;
    if (ok?.properties) lines.push('', `**Resposta de sucesso:**`, '', fields(ok));
    lines.push('');
  }
}
lines.push(
  '## Erros',
  '',
  'Todos os erros têm o mesmo formato: `{ "error": "CODIGO", "message": "texto", "requestId": "..." }`.',
  'Erros 503 trazem o cabeçalho `Retry-After` (temporário: tente de novo).',
  '',
);
writeFileSync('docs/api.md', lines.join('\n'));
console.log('docs/api.md atualizado');
