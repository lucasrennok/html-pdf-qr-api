import { handler, HttpError, json } from '../lib/http';
import { clientIdFrom } from '../lib/identity';
import { getPdfJob } from '../services/pdf-jobs';
import { jobIdSchema } from '../services/schemas';

// GET /pdf/{jobId}: situação do pedido; quando pronto, devolve um link temporário do PDF.
export const main = handler(async (event, requestId) => {
  const clientId = clientIdFrom(event);
  const parsed = jobIdSchema.safeParse(event.pathParameters?.jobId);
  if (!parsed.success) throw new HttpError(400, 'VALIDATION_ERROR', 'jobId: precisa ser um UUID.');
  return json(200, await getPdfJob(clientId, parsed.data), requestId);
});
