import { randomUUID } from 'node:crypto';
import type { Bus } from './bus.ts';

/** Sliding window. Shared through Redis when there is one, otherwise per instance. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private bus: Bus;
  private sweep: NodeJS.Timeout;
  constructor(bus: Bus) {
    this.bus = bus;
    this.sweep = setInterval(() => {
      const old = Date.now() - 900_000;
      for (const [k, t] of this.hits) if (t[t.length - 1]! < old) this.hits.delete(k);
    }, 60_000);
    this.sweep.unref();
  }

  /** Counts one attempt. Returns 0 if allowed, otherwise the seconds to wait. */
  async take(key: string, limit: number, windowMs: number): Promise<number> {
    const redis = this.bus.redis;
    const now = Date.now();
    if (redis) {
      try {
        const [wait] = (await redis.eval(
          `redis.call('ZREMRANGEBYSCORE', KEYS[1], 0, ARGV[1] - ARGV[2])
           if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then
             return {redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')[2] + ARGV[2] - ARGV[1]}
           end
           redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
           redis.call('PEXPIRE', KEYS[1], ARGV[2])
           return {0}`,
          1, `krikbuzz:rate:${key}`, now, windowMs, limit, randomUUID())) as number[];
        return wait! > 0 ? Math.ceil(wait! / 1000) : 0;
      } catch { /* Redis went away mid-call: count locally instead. */ }
    }
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - windowMs);
    if (recent.length >= limit) return Math.max(1, Math.ceil((recent[0]! + windowMs - now) / 1000));
    recent.push(now);
    this.hits.set(key, recent);
    return 0;
  }
}
