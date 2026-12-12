import { defineConfig } from 'vitest/config';

// Regressão E2E: roda contra uma API de verdade (E2E_BASE_URL), sem o setup dos testes unitários.
export default defineConfig({
  test: {
    include: ['test/e2e/**/*.e2e.ts'],
    testTimeout: 60_000,
    retry: 1,
  },
});
