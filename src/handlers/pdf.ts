import { config } from '../config';
import { handler, json, parseBody } from '../lib/http';
import { clientIdFrom } from '../lib/identity';
import { submitPdfJob } from '../services/pdf-jobs';
import { pdfRequestSchema } from '../services/schemas';

// POST /pdf: registra o pedido e responde na hora (202). O PDF é gerado em segundo plano.
export const main = handler(async (event, requestId) => {
  const clientId = clientIdFrom(event);
  // O limite vale para o corpo inteiro (HTML + opções; 1 KB a mais para as opções).
  const input = parseBody(event, pdfRequestSchema, (config().MAX_HTML_KB + 1) * 1024);
  const job = await submitPdfJob(clientId, input);
  const res = json(202, job, requestId);
  if (typeof res !== 'string') res.headers = { ...res.headers, Location: job.statusUrl };
  return res;
});
