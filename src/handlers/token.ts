import { issueToken } from '../lib/auth';
import { handler, HttpError, json, parseBody } from '../lib/http';
import { log } from '../lib/log';
import { tokenRequestSchema } from '../services/schemas';

// POST /auth/token: troca o id e a senha do cliente por um token com validade.
export const main = handler(async (event, requestId) => {
  const { clientId, clientSecret } = parseBody(event, tokenRequestSchema, 4 * 1024);
  const token = await issueToken(clientId, clientSecret);
  if (!token) {
    // Mesma mensagem para cliente inexistente e senha errada.
    throw new HttpError(401, 'INVALID_CLIENT', 'Credenciais inválidas.');
  }
  log.info('token_issued', { requestId, clientId });
  return json(200, token, requestId);
});
