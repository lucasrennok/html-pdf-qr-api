import { handler, json } from '../lib/http';
import { config } from '../config';

// GET /health: pública, só confirma que a API está de pé.
// Fica fora do caos: é o sinal usado pelos testes e pelo monitoramento.
export const main = handler(
  async (_event, requestId) => json(200, { status: 'ok', stage: config().STAGE }, requestId),
  {
    chaos: false,
  },
);
