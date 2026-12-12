// Servidor MCP (Model Context Protocol): deixa agentes de IA (Claude, Cursor, Copilot...)
// usarem a API como ferramentas, sempre autenticados com token.
// Configuração por variáveis: API_URL, API_CLIENT_ID, API_CLIENT_SECRET.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { ApiClient, ApiError } from './mcp/client';

export function createMcpServer(client: ApiClient): McpServer {
  const server = new McpServer({ name: 'html-pdf-qr-api', version: '4.0.0' });

  server.registerTool(
    'html_to_pdf',
    {
      title: 'Converter HTML em PDF',
      description:
        'Converte um HTML em PDF (gerado em segundo plano) e devolve um link temporário para baixar. ' +
        'Não carrega recursos externos (imagens só como data: URI).',
      inputSchema: {
        html: z.string().min(1).describe('HTML completo ou trecho'),
        format: z.enum(['A4', 'Letter', 'Legal']).optional(),
        landscape: z.boolean().optional(),
      },
    },
    async (args) => {
      try {
        // O destino é sempre o API_URL configurado; os argumentos vão no corpo (sem SSRF).
        const job = await client.htmlToPdf(args); // nosemgrep: mcp-ssrf-typescript
        if (job.status === 'failed') {
          return toolError(new ApiError(422, job.errorCode ?? 'FAILED', 'O PDF falhou.')); // nosemgrep: mcp-ssrf-typescript
        }
        return {
          content: [
            { type: 'text', text: `PDF pronto (${job.bytes} bytes). Link válido por ${job.expiresIn} s: ${job.url}` },
            { type: 'resource_link', uri: job.url ?? '', name: `${job.jobId}.pdf`, mimeType: 'application/pdf' },
          ],
        };
      } catch (err) {
        return toolError(err);
      }
    },
  );

  server.registerTool(
    'generate_qrcode',
    {
      title: 'Gerar QR Code',
      description: 'Gera um QR Code (PNG), salva no S3 e devolve a imagem e um link temporário.',
      inputSchema: {
        text: z.string().min(1).max(2000).describe('Texto ou URL'),
        size: z.number().int().min(128).max(1024).optional(),
      },
    },
    async (args) => {
      try {
        // nosemgrep: mcp-ssrf-typescript -- destino fixo (API_URL), argumentos no corpo
        const out = await client.qrcode({ ...args, includeBase64: true });
        return {
          content: [
            { type: 'text', text: `QR Code salvo. Link válido por ${out.expiresIn} s: ${out.url}` },
            { type: 'image', mimeType: 'image/png', data: out.pngBase64 ?? '' },
          ],
        };
      } catch (err) {
        return toolError(err);
      }
    },
  );

  return server;
}

function toolError(err: unknown) {
  const message = err instanceof ApiError ? `${err.code}: ${err.message}` : 'Falha ao chamar a API.';
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

if (require.main === module) {
  const { API_URL, API_CLIENT_ID, API_CLIENT_SECRET } = process.env;
  if (!API_URL || !API_CLIENT_ID || !API_CLIENT_SECRET) {
    console.error('Defina API_URL, API_CLIENT_ID e API_CLIENT_SECRET.');
    process.exit(1);
  }
  const server = createMcpServer(
    new ApiClient({ baseUrl: API_URL, clientId: API_CLIENT_ID, clientSecret: API_CLIENT_SECRET }),
  );
  void server.connect(new StdioServerTransport());
}
