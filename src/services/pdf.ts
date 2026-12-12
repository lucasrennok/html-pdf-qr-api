import chromium from '@sparticuz/chromium';
import puppeteer, { type Browser, type PDFOptions } from 'puppeteer-core';
import { config } from '../config';
import { HttpError } from '../lib/http';
import type { PdfRequest } from './schemas';

const MARGINS: Record<PdfRequest['margin'], PDFOptions['margin']> = {
  none: { top: '0', right: '0', bottom: '0', left: '0' },
  small: { top: '0.4in', right: '0.4in', bottom: '0.4in', left: '0.4in' },
  normal: { top: '1in', right: '1in', bottom: '1in', left: '1in' },
};

// Limites configuráveis (PDF_RENDER_TIMEOUT_SECONDS e MAX_PDF_MB; padrão 90 s e 50 MB).
// O PDF vai direto para o S3 (não passa pela resposta da API), então o tamanho pode ser grande.
export function pdfLimits(): { timeoutMs: number; maxBytes: number } {
  const c = config();
  return { timeoutMs: c.PDF_RENDER_TIMEOUT_SECONDS * 1000, maxBytes: c.MAX_PDF_MB * 1024 * 1024 };
}

// O navegador fica aberto entre chamadas da mesma Lambda (menos tempo de partida).
let browserPromise: Promise<Browser> | undefined;

async function getBrowser(): Promise<Browser> {
  if (browserPromise) {
    const current = await browserPromise.catch(() => undefined);
    if (current?.connected) return current;
  }
  const localPath = config().CHROMIUM_PATH;
  browserPromise = puppeteer.launch({
    executablePath: localPath ?? (await chromium.executablePath()),
    args: localPath ? ['--no-sandbox', '--disable-dev-shm-usage'] : chromium.args,
    headless: true,
  });
  return browserPromise;
}

export async function closeBrowser(): Promise<void> {
  const browser = await browserPromise?.catch(() => undefined);
  browserPromise = undefined;
  await browser?.close();
}

/**
 * Converte HTML em PDF. Por segurança, o HTML é tratado como não confiável:
 * - JavaScript desligado;
 * - nenhuma requisição de rede ou de arquivo (só data: URI), o que impede SSRF
 *   (ex.: 169.254.169.254) e leitura de arquivos locais (file://);
 * - tempo máximo de renderização e tamanho máximo do PDF.
 */
export async function htmlToPdf(input: PdfRequest, options: { timeoutMs?: number } = {}): Promise<Buffer> {
  const limits = pdfLimits();
  // Nunca passa do tempo configurado; pode ser menor se a Lambda estiver perto do fim.
  const timeoutMs = Math.min(limits.timeoutMs, options.timeoutMs ?? limits.timeoutMs);
  const browser = await getBrowser();
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = req.url();
      if (url.startsWith('data:') || url === 'about:blank') void req.continue();
      else void req.abort('blockedbyclient');
    });
    page.setDefaultTimeout(timeoutMs);
    await page.setContent(input.html, { waitUntil: 'load', timeout: timeoutMs });
    const pdf = await page.pdf({
      format: input.format,
      landscape: input.landscape,
      printBackground: input.printBackground,
      margin: MARGINS[input.margin],
      timeout: timeoutMs,
    });
    if (pdf.byteLength > limits.maxBytes) {
      throw new HttpError(413, 'PDF_TOO_LARGE', `O PDF gerado passa de ${config().MAX_PDF_MB} MB.`);
    }
    return Buffer.from(pdf);
  } finally {
    await context.close().catch(() => undefined);
  }
}
