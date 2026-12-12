import * as z from '../lib/z';

// Schemas das rotas: validam as entradas e geram a documentação (OpenAPI) automaticamente.

export const tokenRequestSchema = z.object({
  clientId: z.string().check(z.minLength(3), z.maxLength(64), z.describe('Id do cliente')),
  clientSecret: z.string().check(z.minLength(16), z.maxLength(256), z.describe('Senha do cliente')),
});

// Opções aceitas no PDF (lista fechada: nada é repassado direto ao Chrome).
export const pdfRequestSchema = z.object({
  html: z
    .string()
    .check(z.minLength(1), z.describe('HTML a converter. Recursos externos não são carregados (use data: URI).')),
  format: z._default(z.enum(['A4', 'Letter', 'Legal']), 'A4'),
  landscape: z._default(z.boolean(), false),
  printBackground: z._default(z.boolean(), true),
  margin: z._default(z.enum(['none', 'small', 'normal']), 'normal'),
});
export type PdfRequest = z.infer<typeof pdfRequestSchema>;

export const jobIdSchema = z.uuid();
