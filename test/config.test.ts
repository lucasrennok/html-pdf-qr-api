import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { buildKey } from '../src/services/storage';

describe('configuração', () => {
  it('exige bucket no modo S3 e alguma chave de assinatura', () => {
    expect(() => loadConfig({ STORAGE: 's3', JWT_SIGNING_KEY: 'x'.repeat(40) })).toThrow(/FILES_BUCKET/);
    expect(() => loadConfig({})).toThrow(/AUTH_SECRET_ARN/);
    expect(loadConfig({ AUTH_SECRET_ARN: 'arn', STORAGE: 's3', FILES_BUCKET: 'b' }).TOKEN_TTL_SECONDS).toBe(900);
    expect(() => loadConfig({ JWT_SIGNING_KEY: 'k', TOKEN_TTL_SECONDS: '10' })).toThrow();
  });

  it('limites do PDF: padrão 90 s e 50 MB, ajustáveis dentro de uma faixa segura', () => {
    const base = { JWT_SIGNING_KEY: 'k' };
    const padrao = loadConfig(base);
    expect([padrao.PDF_RENDER_TIMEOUT_SECONDS, padrao.MAX_PDF_MB]).toEqual([90, 50]);
    const custom = loadConfig({ ...base, PDF_RENDER_TIMEOUT_SECONDS: '300', MAX_PDF_MB: '200' });
    expect([custom.PDF_RENDER_TIMEOUT_SECONDS, custom.MAX_PDF_MB]).toEqual([300, 200]);
    for (const bad of [
      { PDF_RENDER_TIMEOUT_SECONDS: '4' },
      { PDF_RENDER_TIMEOUT_SECONDS: '841' },
      { MAX_PDF_MB: '0' },
      { MAX_PDF_MB: '501' },
      { MAX_PDF_MB: '1.5' },
    ]) {
      expect(() => loadConfig({ ...base, ...bad })).toThrow();
    }
  });

  it('chave do arquivo isola o cliente e não aceita caracteres estranhos', () => {
    const key = buildKey('qrcodes', '../../outro cliente', undefined, new Date('2026-01-02T03:00:00Z'));
    expect(key).toMatch(/^qrcodes\/______outro_cliente\/2026-01-02\/[\w-]+\.png$/);
    expect(buildKey('pdfs', 'vitrine', 'abc', new Date('2026-01-02T03:00:00Z'))).toBe(
      'pdfs/vitrine/2026-01-02/abc.pdf',
    );
  });
});
