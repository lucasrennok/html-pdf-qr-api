import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetConfig } from '../src/config';
import { maybeInjectChaos } from '../src/lib/chaos';

// Sorteio controlado para testar as fronteiras do caos.
const { draws } = vi.hoisted(() => ({ draws: [] as number[] }));
vi.mock('node:crypto', async (orig) => {
  const real = await orig<typeof import('node:crypto')>();
  return { ...real, randomInt: vi.fn((max: number) => (draws.length ? draws.shift()! : real.randomInt(max))) };
});

const env = (v: Record<string, string>) => {
  Object.assign(process.env, v);
  resetConfig();
};
afterEach(() => {
  for (const k of ['CHAOS_ENABLED', 'CHAOS_RATE', 'CHAOS_MODE', 'CHAOS_LATENCY_MS']) delete process.env[k];
  process.env.STAGE = 'local';
  resetConfig();
  draws.length = 0;
});

describe('caos: fronteiras', () => {
  it('taxa 0 ou desligado: nunca injeta', async () => {
    env({ CHAOS_ENABLED: 'true', CHAOS_RATE: '0', CHAOS_MODE: 'error' });
    draws.push(0);
    await expect(maybeInjectChaos('r')).resolves.toBeUndefined();
    env({ CHAOS_ENABLED: 'false', CHAOS_RATE: '1' });
    await expect(maybeInjectChaos('r')).resolves.toBeUndefined();
  });

  it('sorteio abaixo da taxa injeta; igual ou acima não', async () => {
    env({ CHAOS_ENABLED: 'true', CHAOS_RATE: '0.5', CHAOS_MODE: 'error' });
    draws.push(499_999);
    await expect(maybeInjectChaos('r')).rejects.toMatchObject({
      status: 503,
      code: 'CHAOS_INJECTED',
      message: 'Falha injetada pelo teste de caos. Tente de novo.',
    });
    draws.push(500_000);
    await expect(maybeInjectChaos('r')).resolves.toBeUndefined();
  });

  it('modo misto: sorteia entre falha e atraso', async () => {
    env({ CHAOS_ENABLED: 'true', CHAOS_RATE: '1', CHAOS_MODE: 'mixed', CHAOS_LATENCY_MS: '50' });
    draws.push(0, 0);
    await expect(maybeInjectChaos('r')).rejects.toMatchObject({ status: 503 });
    draws.push(0, 1);
    const t = Date.now();
    await expect(maybeInjectChaos('r')).resolves.toBeUndefined();
    expect(Date.now() - t).toBeGreaterThanOrEqual(45);
  });

  it('em prod nunca injeta', async () => {
    env({ STAGE: 'prod', CHAOS_ENABLED: 'true', CHAOS_RATE: '1', CHAOS_MODE: 'error' });
    draws.push(0);
    await expect(maybeInjectChaos('r')).resolves.toBeUndefined();
  });
});
