import QRCode from 'qrcode';
import * as z from '../lib/z';

const hexColor = z.string().check(z.regex(/^#[0-9a-fA-F]{6}$/));

export const qrRequestSchema = z.object({
  text: z.string().check(z.minLength(1), z.maxLength(2000), z.describe('Texto ou URL')),
  size: z._default(z.number().check(z.int(), z.minimum(128), z.maximum(1024)), 350),
  margin: z._default(z.number().check(z.int(), z.minimum(0), z.maximum(10)), 2),
  errorCorrectionLevel: z._default(z.enum(['L', 'M', 'Q', 'H']), 'M'),
  darkColor: z._default(hexColor, '#000000'),
  lightColor: z._default(hexColor, '#ffffff'),
  // Devolve também a imagem em base64 na resposta (além do link no S3).
  includeBase64: z._default(z.boolean(), false),
});
export type QrRequest = z.infer<typeof qrRequestSchema>;

/** Gera o QR Code como PNG. */
export async function generateQrPng(input: QrRequest): Promise<Buffer> {
  return QRCode.toBuffer(input.text, {
    type: 'png',
    width: input.size,
    margin: input.margin,
    errorCorrectionLevel: input.errorCorrectionLevel,
    color: { dark: input.darkColor, light: input.lightColor },
  });
}
