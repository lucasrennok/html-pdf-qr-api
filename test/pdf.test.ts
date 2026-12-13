import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetConfig } from '../src/config';
import { main as submit } from '../src/handlers/pdf';
import { main as status } from '../src/handlers/pdf-status';
import { closeBrowser, htmlToPdf } from '../src/services/pdf';
import { processPdfJob } from '../src/services/pdf-worker';
import { drainLocalQueue, setLocalProcessor } from '../src/services/queue';
import { readLocalFile } from '../src/services/storage';
import { event, parse } from './helpers';

// Fluxo completo do PDF com Chrome de verdade: pedido (202) → fila → geração → consulta → arquivo.
const hasChrome = Boolean(process.env.CHROMIUM_PATH);

async function gerar(html: string, extra: object = {}) {
  const r = parse(await submit(event({ clientId: 'vitrine', body: { html, ...extra } })));
  await drainLocalQueue();
  const jobId = String(r.body.jobId);
  const s = parse(await status({ ...event({ clientId: 'vitrine' }), pathParameters: { jobId } } as never));
  return { submit: r, status: s };
}

describe.skipIf(!hasChrome)('PDF assíncrono', () => {
  beforeAll(() => {
    resetConfig();
    setLocalProcessor((jobId) => processPdfJob(jobId));
  });
  afterAll(async () => {
    setLocalProcessor(undefined);
    await closeBrowser();
  });

  it('pedido responde 202 na hora; depois o PDF fica pronto no armazenamento', async () => {
    const { submit: r, status: s } = await gerar('<h1>Olá, PDF</h1>', { margin: 'small' });
    expect(r.status).toBe(202);
    expect(r.body).toMatchObject({ status: 'queued', statusUrl: `/pdf/${r.body.jobId}` });
    expect(r.headers.Location).toBe(`/pdf/${r.body.jobId}`);
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ jobId: r.body.jobId, status: 'done', expiresIn: 900 });
    const key = String(s.body.url).split('/local-files/')[1];
    const pdf = await readLocalFile(key);
    expect(pdf?.subarray(0, 5).toString()).toBe('%PDF-');
    expect(s.body.bytes).toBe(pdf?.byteLength);
    // O HTML do pedido é apagado depois de processar.
    expect(await readLocalFile(`jobs/${String(r.body.jobId)}/input.json`)).toBeNull();
  });

  it('bloqueia rede e JavaScript do HTML (SSRF)', async () => {
    const hits: string[] = [];
    const server = createServer((req, res) => {
      hits.push(req.url ?? '');
      res.end('x');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const html = `<img src="${base}/img"><link rel="stylesheet" href="${base}/css">
      <iframe src="${base}/frame"></iframe><iframe src="file:///etc/passwd"></iframe>
      <script>fetch('${base}/js')</script><p>ok</p>`;
    const { status: s } = await gerar(html);
    server.close();
    expect(s.body.status).toBe('done');
    expect(hits).toEqual([]);
  });

  it('respeita o tamanho máximo configurado (MAX_PDF_MB): pedido falha com PDF_TOO_LARGE', async () => {
    process.env.MAX_PDF_MB = '1';
    resetConfig();
    try {
      // ~950 KB de texto aleatório (não comprime) gera um PDF de pouco mais de 1 MB.
      const text = randomBytes(700_000)
        .toString('base64')
        .replace(/(.{80})/g, '$1 ');
      const { status: s } = await gerar(`<p style="font-size:6px;word-break:break-all">${text}</p>`, {
        margin: 'none',
      });
      expect(s.body).toMatchObject({ status: 'failed', errorCode: 'PDF_TOO_LARGE' });
    } finally {
      delete process.env.MAX_PDF_MB;
      resetConfig();
    }
  }, 120_000);

  it('respeita o tempo máximo de geração', async () => {
    const input = {
      html: '<p>a</p>',
      format: 'A4',
      landscape: false,
      printBackground: true,
      margin: 'normal',
    } as const;
    await expect(htmlToPdf(input, { timeoutMs: 1 })).rejects.toThrow(/timeout|timed out/i);
  });

  it('valida as opções e o tamanho do HTML no pedido', async () => {
    expect(parse(await submit(event({ clientId: 'vitrine', body: { html: '' } }))).status).toBe(400);
    expect(parse(await submit(event({ clientId: 'vitrine', body: { html: 'a', format: 'A0' } }))).status).toBe(400);
    process.env.MAX_HTML_KB = '1';
    resetConfig();
    const big = parse(await submit(event({ clientId: 'vitrine', body: { html: 'a'.repeat(5000) } })));
    const ok = parse(await submit(event({ clientId: 'vitrine', body: { html: 'a'.repeat(900) } })));
    delete process.env.MAX_HTML_KB;
    resetConfig();
    expect(big.status).toBe(413);
    expect(ok.status).toBe(202);
  });
});
