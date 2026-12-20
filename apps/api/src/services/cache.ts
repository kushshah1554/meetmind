import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';

/** What `make` gave for this key a moment ago, or what it gives now. */
export type Cache = <T>(
  key: unknown[],
  seconds: number,
  make: () => Promise<T>,
  keep?: (value: T) => boolean,
) => Promise<T>;

export const noCache: Cache = (_key, _seconds, make) => make();

export const redisCache =
  (redis: Redis): Cache =>
  async (key, seconds, make, keep = () => true) => {
    const name = `cache:${createHash('sha256').update(JSON.stringify(key)).digest('hex')}`;
    // Without Redis the cache is only missing: the answer is still made.
    const found = await redis.get(name).catch(() => null);
    if (found) return JSON.parse(found);
    const value = await make();
    if (keep(value)) await redis.set(name, JSON.stringify(value), 'EX', seconds).catch(() => {});
    return value;
  };
