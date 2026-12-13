// Baixa as fontes extras da Lambda do PDF para fonts/extra/ (usado pelo Dockerfile).
// O Chromium da Lambda só vem com a Open Sans (latim, grego, cirílico e hebraico). Sem estas
// fontes, emoji, chinês/japonês/coreano, árabe, hindi e tailandês saem em branco no PDF.
// Elas ficam no servidor: o HTML não precisa embutir nada e não fica maior. O Chrome só usa
// cada fonte quando o texto tem um caractere que a Open Sans não tem.
//
// Cada arquivo tem versão fixa e hash SHA-256 conferido (o build falha se o arquivo mudar).
// Uso: npm run fonts   (ou: node scripts/fetch-fonts.mjs)
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const NOTO =
  'https://raw.githubusercontent.com/notofonts/notofonts.github.io/a8831931a4448acfd28a3a2f21b128146e83a3a4/fonts';
const FONTS = [
  {
    file: 'NotoColorEmoji.ttf',
    url: 'https://raw.githubusercontent.com/googlefonts/noto-emoji/v2.051/fonts/NotoColorEmoji.ttf',
    sha256: '72a635cb3d2f3524c51620cdde406b217204e8a6a06c6a096ff8ed4b5fd6e27b',
  },
  {
    // Chinês, japonês e coreano (um arquivo com todos; o negrito é simulado pelo Chrome).
    file: 'NotoSansCJK-Regular.ttc',
    url: 'https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/OTC/NotoSansCJK-Regular.ttc',
    sha256: 'b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a',
  },
  {
    file: 'NotoSansArabic-Regular.ttf',
    url: `${NOTO}/NotoSansArabic/hinted/ttf/NotoSansArabic-Regular.ttf`,
    sha256: 'bdff3e5659d67e67def05b33f749683b9376ae819d65d3dd62ac4640b3aaef48',
  },
  {
    file: 'NotoSansArabic-Bold.ttf',
    url: `${NOTO}/NotoSansArabic/hinted/ttf/NotoSansArabic-Bold.ttf`,
    sha256: '4e5462d2e8be880317b9f49b5b2da109ddb6a3563d91cc604b67f3535832a555',
  },
  {
    file: 'NotoSansDevanagari-Regular.ttf',
    url: `${NOTO}/NotoSansDevanagari/hinted/ttf/NotoSansDevanagari-Regular.ttf`,
    sha256: '4e3c66638958c3e2ab5d37f47a8deb89fffeb7be9985c665a519bbc7ba762313',
  },
  {
    file: 'NotoSansDevanagari-Bold.ttf',
    url: `${NOTO}/NotoSansDevanagari/hinted/ttf/NotoSansDevanagari-Bold.ttf`,
    sha256: '6a09c8d797cfc803d32cdc731e809424d74cbaff59f503de34ade421a08e5bc2',
  },
  {
    file: 'NotoSansThai-Regular.ttf',
    url: `${NOTO}/NotoSansThai/hinted/ttf/NotoSansThai-Regular.ttf`,
    sha256: '61cf814eec46b294d6ea4401ac295d0cecd5207bd2331dcc5a15e7301d30ee44',
  },
  {
    file: 'NotoSansThai-Bold.ttf',
    url: `${NOTO}/NotoSansThai/hinted/ttf/NotoSansThai-Bold.ttf`,
    sha256: '2ac6c6e8a478e23b15f76e4894af1fa2210f8f350e4e6e54aad530bec03efbfb',
  },
  {
    // Símbolos matemáticos e técnicos (∑ ∞ ≠ → ★ ✓).
    file: 'NotoSansMath-Regular.ttf',
    url: `${NOTO}/NotoSansMath/hinted/ttf/NotoSansMath-Regular.ttf`,
    sha256: 'd51afd5739c7ba6c44fcab35a88160e25dfb69a2d4ad0bd99533f8d894af1f96',
  },
];

const dir = join(import.meta.dirname, '..', 'fonts', 'extra');
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

await mkdir(dir, { recursive: true });
for (const font of FONTS) {
  const target = join(dir, font.file);
  if (existsSync(target) && sha256(await readFile(target)) === font.sha256) {
    console.log(`ok (já baixada) ${font.file}`);
    continue;
  }
  const res = await fetch(font.url);
  if (!res.ok) throw new Error(`Falha ao baixar ${font.file}: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  const hash = sha256(data);
  // Hash público (não é segredo): comparação direta é segura aqui.
  // nosemgrep: node_timing_attack
  if (hash !== font.sha256) throw new Error(`Hash diferente para ${font.file}: ${hash}`);
  // Grava num arquivo temporário e renomeia: nunca fica uma fonte pela metade.
  await writeFile(`${target}.tmp`, data);
  await rename(`${target}.tmp`, target);
  console.log(`ok ${font.file} (${(data.byteLength / 1024 / 1024).toFixed(1)} MB)`);
}
