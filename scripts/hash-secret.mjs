// Gera uma senha forte para um cliente da API e o hash scrypt dela.
// Uso: npm run hash-secret [senha]   (sem senha, gera uma aleatória)
// A senha vai para o cliente; no segredo da AWS (ou no .env local) fica só o hash.
import { randomBytes, scrypt } from 'node:crypto';
import { promisify } from 'node:util';

const secret = process.argv[2] ?? randomBytes(32).toString('base64url');
if (secret.length < 16) {
  console.error('A senha precisa ter pelo menos 16 caracteres.');
  process.exit(1);
}
const salt = randomBytes(16);
const hash = await promisify(scrypt)(secret, salt, 32, { N: 16384, r: 8, p: 1 });
console.log(`clientSecret: ${secret}`);
console.log(`secretHash:   scrypt$16384$8$1$${salt.toString('base64')}$${hash.toString('base64')}`);
