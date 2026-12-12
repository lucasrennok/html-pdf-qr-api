// zod "mini": a mesma validação do zod, mas o esbuild remove o que não é usado
// (poucos KB por Lambda, contra ~450 KB do zod completo). Mensagens de erro em português.
// Use sempre: import * as z from '../lib/z';
import { config } from 'zod/mini';
import pt from 'zod/v4/locales/pt.js';

config(pt());

export * from 'zod/mini';
