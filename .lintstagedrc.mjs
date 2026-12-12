// Roda antes de cada commit, só nos arquivos alterados.
export default {
  '*.{ts,mjs,js}': ['eslint --fix --max-warnings=0', 'prettier --write'],
  '*.{json,yml,yaml,md}': ['prettier --write'],
  // Impede commit de senha, token ou chave (inclui arquivos .env).
  '*': ['secretlint --maskSecrets'],
};
