// Build com esbuild: cada Lambda em zip vira um único arquivo minificado, só com o código
// que ela usa (tree-shaking, inclusive dos clientes da AWS SDK v3). O Chromium e o Puppeteer
// ficam de fora: só a Lambda do PDF (imagem Docker) usa.
import { build } from 'esbuild';
import { readdirSync, rmSync, statSync } from 'node:fs';

const HEAVY = ['@sparticuz/chromium', 'puppeteer-core'];
const ZIP_LAMBDAS = {
  health: 'src/handlers/health.ts',
  token: 'src/handlers/token.ts',
  authorizer: 'src/handlers/authorizer.ts',
  'pdf-submit': 'src/handlers/pdf.ts',
  'pdf-status': 'src/handlers/pdf-status.ts',
  qrcode: 'src/handlers/qrcode.ts',
  docs: 'src/handlers/docs.ts',
};

rmSync('dist', { recursive: true, force: true });
const common = {
  bundle: true,
  platform: 'node',
  target: 'node26',
  format: 'cjs',
  sourcemap: true,
  legalComments: 'none',
  logLevel: 'warning',
};

// ESM (.mjs): com ele o esbuild usa a versão ESM dos pacotes e remove o que não é usado.
// O banner recria o require para as poucas dependências que ainda usam CommonJS.
const esm = {
  format: 'esm',
  outExtension: { '.js': '.mjs' },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
};

// 1. Lambdas leves (zip): uma pasta por função com index.mjs.
for (const [name, entry] of Object.entries(ZIP_LAMBDAS)) {
  const result = await build({
    ...common,
    ...esm,
    entryPoints: { index: entry },
    outdir: `dist/lambdas/${name}`,
    minify: true,
    external: HEAVY,
    metafile: true,
  });
  const inputs = Object.keys(result.metafile.inputs);
  if (inputs.some((p) => HEAVY.some((h) => p.includes(`node_modules/${h}`)))) {
    throw new Error(`A Lambda ${name} não pode depender do Chromium/Puppeteer.`);
  }
}

// 2. Lambda do PDF (imagem Docker): Chromium e Puppeteer instalados na imagem; o resto embutido.
await build({
  ...common,
  ...esm,
  entryPoints: { index: 'src/handlers/pdf-worker.ts' },
  outdir: 'dist/worker',
  minify: true,
  external: HEAVY,
});

// 3. Ferramentas locais: servidor que imita o API Gateway e servidor MCP para agentes de IA.
await build({
  ...common,
  entryPoints: { 'local-server': 'src/local-server.ts', 'mcp-server': 'src/mcp-server.ts' },
  outdir: 'dist',
  external: HEAVY,
});

const kb = (dir) => (readdirSync(dir).reduce((s, f) => s + statSync(`${dir}/${f}`).size, 0) / 1024).toFixed(0);
for (const name of Object.keys(ZIP_LAMBDAS)) {
  const js = (statSync(`dist/lambdas/${name}/index.mjs`).size / 1024).toFixed(0);
  console.log(`  ${name.padEnd(11)} ${js.padStart(5)} KB (com source map: ${kb(`dist/lambdas/${name}`)} KB)`);
}
console.log(`  worker      ${(statSync('dist/worker/index.mjs').size / 1024).toFixed(0).padStart(5)} KB + Chromium`);
console.log('Build pronto em dist/');
