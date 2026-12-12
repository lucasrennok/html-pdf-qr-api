import { config } from '../config';
import { handler, json, parseBody } from '../lib/http';
import { clientIdFrom } from '../lib/identity';
import { log } from '../lib/log';
import { generateQrPng, qrRequestSchema } from '../services/qrcode';
import { buildKey, storage } from '../services/storage';

// POST /qrcode: gera o QR Code, salva no S3 e devolve um link temporário.
export const main = handler(async (event, requestId) => {
  const clientId = clientIdFrom(event);
  const input = parseBody(event, qrRequestSchema, 8 * 1024);
  const png = await generateQrPng(input);
  const key = buildKey('qrcodes', clientId);
  await storage().put(key, png, 'image/png', clientId);
  log.info('qrcode_created', { requestId, clientId, key, bytes: png.byteLength });
  return json(
    201,
    {
      key,
      url: await storage().url(key),
      expiresIn: config().FILE_URL_TTL_SECONDS,
      // A imagem é pequena (alguns KB); vai na resposta só se pedida, e nunca no log.
      ...(input.includeBase64 ? { pngBase64: png.toString('base64') } : {}),
    },
    requestId,
  );
});
