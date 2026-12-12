import { randomInt } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../config';
import { HttpError } from './http';
import { log } from './log';

/**
 * Engenharia do caos: com o caos ligado (só em local e dev), uma fração das
 * chamadas recebe um atraso ou uma falha 503 de propósito. Serve para provar que
 * clientes, alarmes, deploy canário e testes de carga lidam bem com falhas reais.
 */
export async function maybeInjectChaos(route: string): Promise<void> {
  const cfg = config();
  if (!cfg.CHAOS_ENABLED || cfg.STAGE === 'prod' || cfg.CHAOS_RATE <= 0) return;
  if (randomInt(1_000_000) >= cfg.CHAOS_RATE * 1_000_000) return;

  const mode = cfg.CHAOS_MODE === 'mixed' ? (randomInt(2) === 0 ? 'error' : 'latency') : cfg.CHAOS_MODE;
  // Stryker disable next-line all: conteúdo do log, não é regra
  log.warn('chaos_injected', { route, mode });
  if (mode === 'latency') {
    await sleep(cfg.CHAOS_LATENCY_MS);
    return;
  }
  throw new HttpError(503, 'CHAOS_INJECTED', 'Falha injetada pelo teste de caos. Tente de novo.');
}
