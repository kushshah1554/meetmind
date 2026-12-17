import { setTimeout as sleep } from 'node:timers/promises';
import type { HealthRepository } from '../repositories/health.js';

const TIMEOUT_MS = 2000;

/** A hung dependency must not hang the probe, so each check races a timer. */
async function check(ping: () => Promise<unknown>, onError: (err: unknown) => void) {
  const timer = new AbortController();
  try {
    await Promise.race([
      ping(),
      sleep(TIMEOUT_MS, undefined, { signal: timer.signal }).then(() => {
        throw new Error(`timed out after ${TIMEOUT_MS} ms`);
      }),
    ]);
    return 'up' as const;
  } catch (err) {
    onError(err);
    return 'down' as const;
  } finally {
    timer.abort();
  }
}

export async function checkReadiness(
  repo: HealthRepository,
  onError: (dependency: string, err: unknown) => void,
) {
  const run = (name: keyof HealthRepository) => check(repo[name], (err) => onError(name, err));
  const [database, redis, storage] = await Promise.all([
    run('database'),
    run('redis'),
    run('storage'),
  ]);
  const checks = { database, redis, storage };
  return { ready: Object.values(checks).every((state) => state === 'up'), checks };
}
