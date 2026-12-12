import js from '@eslint/js';
import security from 'eslint-plugin-security';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['dist/**', 'coverage/**', 'node_modules/**', '.aws-sam/**', '.data/**', 'reports/**', '.stryker-tmp/**'],
  },
  {
    files: ['**/*.ts'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended, security.configs.recommended],
    languageOptions: { globals: globals.node },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      // Acesso por chave vem de dados validados (zod) ou de constantes internas.
      'security/detect-object-injection': 'off',
    },
  },
  {
    files: ['test/**/*.ts'],
    rules: { 'security/detect-non-literal-fs-filename': 'off' },
  },
  // Testes de carga (k6): módulos ES com as variáveis globais do k6.
  {
    files: ['perf/**/*.js'],
    extends: [js.configs.recommended],
    languageOptions: { sourceType: 'module', globals: { __ENV: 'readonly', __VU: 'readonly', __ITER: 'readonly' } },
  },
  {
    files: ['**/*.mjs'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
  },
);
