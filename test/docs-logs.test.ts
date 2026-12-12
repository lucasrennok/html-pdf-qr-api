import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetConfig } from '../src/config';
import { openapi, page, publicBaseUrl } from '../src/handlers/docs';
import { main as qrcode } from '../src/handlers/qrcode';
import { errorText, log, sanitize } from '../src/lib/log';
import { event, parse } from './helpers';

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.LOG_LEVEL;
  resetConfig();
});

describe('documentação das rotas', () => {
  it('OpenAPI gerado dos schemas: todas as rotas, com os limites de validação', async () => {
    const r = parse(await openapi(event({})));
    expect(r.body.openapi).toBe('3.1.0');
    const paths = r.body.paths as Record<string, Record<string, unknown>>;
    expect(Object.keys(paths).sort()).toEqual(['/auth/token', '/health', '/pdf', '/pdf/{jobId}', '/qrcode']);
    const qr = JSON.stringify(paths['/qrcode']);
    expect(qr).toContain('"maximum":1024');
    expect(qr).toContain('"maxLength":2000');
    const pdf = paths['/pdf'] as { post: { responses: Record<string, unknown>; security: unknown } };
    expect(Object.keys(pdf.post.responses)).toContain('202');
    expect(pdf.post.security).toEqual([{ bearer: [] }]);
  });

  it('endereço do servidor vem do API Gateway (com estágio) ou do ambiente local', () => {
    const aws = { requestContext: { domainName: 'abc.execute-api.us-east-1.amazonaws.com', stage: 'prod' } } as never;
    expect(publicBaseUrl(aws)).toBe('https://abc.execute-api.us-east-1.amazonaws.com/prod');
    const def = { requestContext: { domainName: 'api.exemplo.com', stage: '$default' } } as never;
    expect(publicBaseUrl(def)).toBe('https://api.exemplo.com');
    expect(publicBaseUrl({ requestContext: {} } as never)).toBe(process.env.PUBLIC_URL ?? 'http://localhost:3000');
  });

  it('página: Swagger UI com versão fixa, SRI e CSP que só libera o script esperado', async () => {
    const r = (await page(event({}))) as { statusCode: number; headers: Record<string, string>; body: string };
    expect(r.statusCode).toBe(200);
    expect(r.headers['Content-Type']).toContain('text/html');
    expect(r.body).toMatch(/swagger-ui-dist@\d+\.\d+\.\d+\/swagger-ui-bundle\.js" integrity="sha384-/);
    const inline = /<script>([^<]+)<\/script>/.exec(r.body)![1];
    const hash = createHash('sha256').update(inline).digest('base64');
    expect(r.headers['Content-Security-Policy']).toContain(`'sha256-${hash}'`);
    expect(r.headers['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    expect(r.headers['Content-Security-Policy']).not.toContain("script-src 'unsafe-inline'");
  });
});

describe('logs', () => {
  it('nunca grava HTML, base64, token ou senha; corta textos longos', () => {
    const blob = 'A'.repeat(500);
    expect(
      sanitize({
        html: '<h1>x</h1>',
        accessToken: 'eyJ.x.y',
        clientSecret: 'segredo',
        pngBase64: 'iVBOR',
        campo: blob,
        texto: `${'palavra '.repeat(40)}`,
        ok: 'curto',
        n: 3,
      }),
    ).toEqual({
      html: '[omitido]',
      accessToken: '[omitido]',
      clientSecret: '[omitido]',
      pngBase64: '[omitido]',
      campo: '[omitido: 500 caracteres]',
      texto: `${'palavra '.repeat(40).slice(0, 200)}…(+120)`,
      ok: 'curto',
      n: 3,
    });
    expect(errorText(new Error('x'.repeat(300)))).toHaveLength(201);
    expect(errorText('simples')).toBe('simples');
  });

  it('respeita o nível (LOG_LEVEL) e grava objeto estruturado', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    log.debug('a');
    log.info('b', { x: 1 });
    expect(debug).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith({ level: 'info', event: 'b', x: 1 });
    process.env.LOG_LEVEL = 'debug';
    log.debug('c');
    expect(debug).toHaveBeenCalledTimes(1);
    process.env.LOG_LEVEL = 'error';
    log.info('d');
    expect(info).toHaveBeenCalledTimes(1);
  });

  it('uma rota inteira não vaza o conteúdo nem a imagem para os logs', async () => {
    const lines: string[] = [];
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(JSON.stringify(args));
      });
    }
    const r = parse(
      await qrcode(event({ clientId: 'vitrine', body: { text: 'https://segredo.exemplo/abc', includeBase64: true } })),
    );
    expect(r.status).toBe(201);
    const all = lines.join('\n');
    expect(all).toContain('qrcode_created');
    expect(all).toContain('"durationMs"');
    expect(all).not.toContain('segredo.exemplo');
    expect(all).not.toContain(String(r.body.pngBase64).slice(0, 40));
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThan(600);
  });
});
