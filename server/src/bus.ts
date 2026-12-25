import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import type { ServerMessage } from '../../shared/types.ts';
import type { Forced } from './simulator.ts';

export type BusEvent =
  | { kind: 'broadcast'; message: ServerMessage }
  | { kind: 'simulate'; outcome: Forced | null }
  | { kind: 'presence'; count: number };

type Handler = (e: BusEvent, origin: string) => void;

/**
 * Moves events between server instances. Events are always handled locally first, so one instance
 * works without Redis and a Redis outage never stops the fans connected to the instance that bowls.
 */
export class Bus {
  readonly id = randomUUID();
  private handlers: Handler[] = [];
  private pub: Redis | null = null;
  private sub: Redis | null = null;
  private static CHANNEL = 'krikbuzz:events';

  constructor(redisUrl: string | null) {
    if (!redisUrl) return;
    const options = { maxRetriesPerRequest: 1, enableOfflineQueue: false, retryStrategy: (n: number) => Math.min(n * 200, 3000) };
    this.pub = new Redis(redisUrl, options);
    this.sub = new Redis(redisUrl, { ...options, enableOfflineQueue: true, maxRetriesPerRequest: null });
    let warned = false;
    const warn = (e: Error) => { if (!warned) { warned = true; console.error('redis:', e.message); } };
    this.pub.on('error', warn);
    this.sub.on('error', warn);
    this.pub.on('ready', () => { warned = false; console.log('redis connected'); });
    this.sub.subscribe(Bus.CHANNEL).catch(warn);
    this.sub.on('message', (_c, raw) => {
      const { origin, event } = JSON.parse(raw) as { origin: string; event: BusEvent };
      if (origin !== this.id) this.deliver(event, origin);
    });
  }

  get redis() { return this.pub?.status === 'ready' ? this.pub : null; }

  on(h: Handler) { this.handlers.push(h); }

  emit(event: BusEvent) {
    this.deliver(event, this.id);
    this.redis?.publish(Bus.CHANNEL, JSON.stringify({ origin: this.id, event })).catch(() => {});
  }
  broadcast(message: ServerMessage) { this.emit({ kind: 'broadcast', message }); }

  private deliver(e: BusEvent, origin: string) { for (const h of this.handlers) h(e, origin); }

  close() { this.pub?.disconnect(); this.sub?.disconnect(); }
}
