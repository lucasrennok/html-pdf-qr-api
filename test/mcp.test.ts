import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as pdf from '../src/services/pdf';
import { resetConfig } from '../src/config';
import { clearAuthCache } from '../src/lib/auth';
import { createLocalServer } from '../src/local-server';
import { ApiClient, ApiError } from '../src/mcp/client';
import { createMcpServer } from '../src/mcp-server';
import { TEST_CLIENT } from './setup';

const http = createLocalServer();
let base = '';

beforeAll(async () => {
  resetConfig();
  clearAuthCache();
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  // Links dos arquivos locais apontam para este servidor de teste.
  process.env.PUBLIC_URL = base;
  resetConfig();
});
afterAll(async () => {
  delete process.env.PUBLIC_URL;
  resetConfig();
  await new Promise<void>((resolve) => http.close(() => resolve()));
});

describe('cliente da API', () => {
  it('pede o token uma vez e reaproveita', async () => {
    let tokenCalls = 0;
    const counting: typeof fetch = (input, init) => {
      if (String(input).endsWith('/auth/token')) tokenCalls++;
      return fetch(input, init);
    };
    const api = new ApiClient({
      baseUrl: base,
      clientId: TEST_CLIENT.id,
      clientSecret: TEST_CLIENT.secret,
      fetchImpl: counting,
    });
    await api.qrcode({ text: 'a' });
    await api.qrcode({ text: 'b' });
    expect(tokenCalls).toBe(1);
  });

  it('credencial errada vira ApiError', async () => {
    const api = new ApiClient({ baseUrl: base, clientId: TEST_CLIENT.id, clientSecret: 'x'.repeat(20) });
    await expect(api.qrcode({ text: 'a' })).rejects.toMatchObject({ status: 401, code: 'INVALID_CLIENT' });
    expect(new ApiError(400, 'X', 'y')).toBeInstanceOf(Error);
  });
});

describe('servidor MCP (agentes de IA)', () => {
  async function connect(secret: string) {
    const api = new ApiClient({ baseUrl: base, clientId: TEST_CLIENT.id, clientSecret: secret });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createMcpServer(api).connect(a);
    const client = new Client({ name: 'teste', version: '1.0.0' });
    await client.connect(b);
    return client;
  }

  it('lista as ferramentas e gera QR Code pelo agente', async () => {
    const client = await connect(TEST_CLIENT.secret);
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(['generate_qrcode', 'html_to_pdf']);
    const out = await client.callTool({
      name: 'generate_qrcode',
      arguments: { text: 'https://github.com/lucasrennok' },
    });
    const content = out.content as { type: string; mimeType?: string }[];
    expect(content.map((c) => c.type)).toEqual(['text', 'image']);
    expect(content[1].mimeType).toBe('image/png');
    await client.close();
  });

  it('gera PDF pelo agente: pede, espera a fila e devolve o link', async () => {
    vi.spyOn(pdf, 'htmlToPdf').mockResolvedValue(Buffer.from('%PDF-agente'));
    const client = await connect(TEST_CLIENT.secret);
    const out = await client.callTool({ name: 'html_to_pdf', arguments: { html: '<h1>a</h1>' } });
    const content = out.content as { type: string; uri?: string; mimeType?: string }[];
    expect(content.map((c) => c.type)).toEqual(['text', 'resource_link']);
    expect(content[1]).toMatchObject({ mimeType: 'application/pdf' });
    expect(Buffer.from(await (await fetch(content[1].uri!)).arrayBuffer()).toString()).toBe('%PDF-agente');
    await client.close();
    vi.restoreAllMocks();
  });

  it('erro da API volta como erro da ferramenta (sem derrubar o agente)', async () => {
    const client = await connect('senha-errada-com-tamanho');
    const out = await client.callTool({ name: 'html_to_pdf', arguments: { html: '<p>a</p>' } });
    expect(out.isError).toBe(true);
    expect(JSON.stringify(out.content)).toContain('INVALID_CLIENT');
    await client.close();
  });
});
