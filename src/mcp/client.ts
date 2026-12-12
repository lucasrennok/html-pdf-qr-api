// Cliente da API usado pelo servidor MCP (e por qualquer integração em Node):
// pede o token, guarda até perto de expirar e renova sozinho.
export interface ApiClientOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
}

export interface PdfJobStatus {
  jobId: string;
  status: 'queued' | 'processing' | 'done' | 'failed';
  url?: string;
  bytes?: number;
  expiresIn?: number;
  errorCode?: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class ApiClient {
  private token?: { value: string; expiresAt: number };
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: ApiClientOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async request<T>(path: string, body: unknown, auth = true, retried = false): Promise<T> {
    const headers: Record<string, string> = body === undefined ? {} : { 'content-type': 'application/json' };
    if (auth) headers.authorization = `Bearer ${await this.accessToken()}`;
    const res = await this.fetchImpl(new URL(path.replace(/^\//, ''), this.base()), {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return data as T;
    // Token recusado (expirou no caminho): renova uma vez e tenta de novo.
    if (auth && !retried && (res.status === 401 || res.status === 403)) {
      this.token = undefined;
      return this.request<T>(path, body, auth, true);
    }
    throw new ApiError(res.status, String(data.error ?? 'HTTP_ERROR'), String(data.message ?? res.statusText));
  }

  /** Base com barra no fim (funciona com e sem o estágio na URL, ex.: .../prod/). */
  private base(): string {
    return this.opts.baseUrl.endsWith('/') ? this.opts.baseUrl : `${this.opts.baseUrl}/`;
  }

  async accessToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt) return this.token.value;
    const out = await this.request<{ accessToken: string; expiresIn: number }>(
      '/auth/token',
      { clientId: this.opts.clientId, clientSecret: this.opts.clientSecret },
      false,
    );
    // Renova 60 s antes de expirar.
    this.token = { value: out.accessToken, expiresAt: Date.now() + (out.expiresIn - 60) * 1000 };
    return this.token.value;
  }

  submitPdf(input: { html: string; format?: 'A4' | 'Letter' | 'Legal'; landscape?: boolean }) {
    return this.request<{ jobId: string; status: string; statusUrl: string }>('/pdf', input);
  }

  pdfStatus(jobId: string) {
    return this.request<PdfJobStatus>(`/pdf/${encodeURIComponent(jobId)}`, undefined);
  }

  /** Pede o PDF e espera ficar pronto (consulta a cada intervalo, até o tempo máximo). */
  async htmlToPdf(
    input: { html: string; format?: 'A4' | 'Letter' | 'Legal'; landscape?: boolean },
    { intervalMs = 1000, timeoutMs = 120_000 } = {},
  ): Promise<PdfJobStatus> {
    const { jobId } = await this.submitPdf(input);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const job = await this.pdfStatus(jobId);
      if (job.status === 'done' || job.status === 'failed') return job;
      if (Date.now() > deadline) throw new ApiError(504, 'PDF_TIMEOUT', `O PDF ${jobId} ainda não ficou pronto.`);
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }

  qrcode(input: { text: string; size?: number; includeBase64?: boolean }) {
    return this.request<{ key: string; url: string; expiresIn: number; pngBase64?: string }>('/qrcode', input);
  }
}
