import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { Ball, ServerMessage } from '../../shared/types.ts';
import { applyBall, newMatch } from '../../shared/scorecard.ts';
import type { MatchCard } from '../../shared/scorecard.ts';
import type { Bus } from './bus.ts';
import { MATCH_ID } from './config.ts';
import type { Db } from './db.ts';
import { ballsSince, firstSeq } from './store.ts';

const RECENT = 800;
const MAX_BUFFERED = 1_000_000;

/**
 * Fans out one match to every socket on this instance.
 *
 * Ordering rule: a socket only joins `live` in the same synchronous step that sends it everything up
 * to `lastSeq`. Nothing can be published in between, so there is no gap and no duplicate.
 */
export class Hub {
  private wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  /** The scorecard as of the last ball sent from here. */
  card: MatchCard = newMatch(1);
  private live = new Set<WebSocket>();
  private alive = new WeakSet<WebSocket>();
  private recent: Ball[] = [];
  private frames = new Map<number, string>();
  private lastSeq = 0;
  private firstStored = 1;
  /** Set while missing balls are being read back; later arrivals wait behind it. */
  private filling: Promise<void> | null = null;
  private wanted = 0;
  private peers = new Map<string, { count: number; at: number }>();
  private lastViewers = -1;
  private timers: NodeJS.Timeout[] = [];
  private db: Db;
  private bus: Bus;

  constructor(db: Db, bus: Bus) {
    this.db = db;
    this.bus = bus;
    bus.on((e, origin) => {
      if (e.kind === 'presence') this.peers.set(origin, { count: e.count, at: Date.now() });
      if (e.kind !== 'broadcast') return;
      const m = e.message;
      if (m.type === 'ball') this.onBall(m);
      else {
        if (m.type === 'commentary') this.patch(m.seq, m.text, m.source);
        this.sendAll(JSON.stringify(m));
      }
    });
  }

  async start(server: Server) {
    const [m] = await this.db.query('SELECT last_seq FROM matches WHERE id = $1', [MATCH_ID]);
    this.firstStored = await firstSeq(this.db, MATCH_ID);
    this.lastSeq = Math.max(0, m!.last_seq - RECENT);
    // Another instance may already be bowling, so history goes through the same gate as live balls.
    this.fill(m!.last_seq);
    await this.filling;

    server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
    this.timers.push(setInterval(() => this.heartbeat(), 25_000), setInterval(() => this.presence(), 2_000));
  }

  /** True when somebody is watching anywhere, which is when paying for AI commentary makes sense. */
  get viewers() {
    let n = this.live.size;
    for (const [id, p] of this.peers) {
      if (id === this.bus.id) continue;
      if (Date.now() - p.at > 8000) this.peers.delete(id);
      else n += p.count;
    }
    return n;
  }
  get latestSeq() { return this.lastSeq; }

  /** Recent balls straight from memory, or null when `since` is older than what is kept here. */
  fromMemory(since: number): Ball[] | null {
    const first = this.recent[0]?.seq;
    if (first === undefined || since < first - 1) return null;
    return since >= this.lastSeq ? [] : this.recent.slice(since - first + 1);
  }

  /** Called with the sequence number the database has, in case the bus dropped something. */
  checkGap(stored: number) {
    if (stored > this.lastSeq) this.fill(stored);
  }

  private remember(b: Ball) {
    if (b.seq <= this.lastSeq) return;
    this.recent.push(b);
    this.frames.set(b.seq, JSON.stringify(b));
    this.lastSeq = b.seq;
    this.card = applyBall(this.card, b);
    if (this.recent.length > RECENT) this.frames.delete(this.recent.shift()!.seq);
  }

  private onBall(b: Ball) {
    if (b.seq <= this.lastSeq) return;
    if (this.filling || b.seq !== this.lastSeq + 1) return this.fill(b.seq);
    this.remember(b);
    this.sendAll(this.frames.get(b.seq)!);
  }

  private fill(upTo: number) {
    this.wanted = Math.max(this.wanted, upTo);
    // With nothing to read, the function below would finish before `filling` is even assigned.
    if (this.filling || this.lastSeq >= this.wanted) return;
    this.filling = (async () => {
      try {
        // `wanted` moves if more balls land while a read is in flight.
        while (this.lastSeq < this.wanted) {
          const missed = await ballsSince(this.db, MATCH_ID, this.lastSeq);
          if (!missed.length) break;
          for (const b of missed) { this.remember(b); this.sendAll(this.frames.get(b.seq)!); }
        }
      } catch (e) {
        console.error('could not read missed balls:', (e as Error).message);
      } finally {
        this.filling = null;
      }
    })();
  }

  private patch(seq: number, text: string, source: 'ai' | 'auto') {
    const b = this.recent[seq - (this.recent[0]?.seq ?? 0)];
    if (!b || b.seq !== seq) return;
    b.commentary = text;
    b.commentarySource = source;
    this.frames.set(seq, JSON.stringify(b));
  }

  private sendAll(frame: string) {
    for (const ws of this.live) this.send(ws, frame);
  }
  private send(ws: WebSocket, frame: string) {
    // A phone that stopped reading would grow this buffer forever. Cut it; it reconnects with its seq.
    if (ws.bufferedAmount > MAX_BUFFERED && this.live.has(ws)) return ws.terminate();
    ws.send(frame);
  }

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    if (url.pathname !== '/ws' || url.searchParams.get('matchId') !== MATCH_ID) return refuse('404 Not Found');
    const raw = url.searchParams.get('since');
    const since = raw === null || raw === '' ? null : Number(raw);
    if (since !== null && (!Number.isInteger(since) || since < 0)) return refuse('400 Bad Request');
    this.wss.handleUpgrade(req, socket, head, (ws) => void this.join(ws, since));
  }

  private async join(ws: WebSocket, since: number | null) {
    this.alive.add(ws);
    ws.on('pong', () => this.alive.add(ws));
    ws.on('error', () => ws.terminate());
    ws.on('close', () => this.live.delete(ws));
    ws.send(JSON.stringify({
      type: 'hello', matchId: MATCH_ID, latestSeq: this.lastSeq, firstSeq: this.firstStored, viewers: this.viewers + 1,
    } satisfies ServerMessage));

    // A sequence from the future means the server's history was reset, so the client starts over.
    let sent = since === null ? this.lastSeq : since > this.lastSeq ? 0 : since;
    try {
      while (this.fromMemory(sent) === null && this.lastSeq > sent) {
        const old = await ballsSince(this.db, MATCH_ID, sent);
        if (!old.length) break;
        for (const b of old) ws.send(JSON.stringify(b));
        sent = old[old.length - 1]!.seq;
      }
    } catch (e) {
      console.error('replay failed:', (e as Error).message);
      return ws.close(1011, 'replay failed');
    }
    if (ws.readyState !== WebSocket.OPEN) return;

    // From here to the end there is no await.
    for (const b of this.fromMemory(sent) ?? []) ws.send(this.frames.get(b.seq)!);
    ws.send(JSON.stringify({ type: 'live', latestSeq: this.lastSeq } satisfies ServerMessage));
    this.live.add(ws);
  }

  private heartbeat() {
    for (const ws of this.wss.clients) {
      if (!this.alive.has(ws)) { ws.terminate(); continue; }
      this.alive.delete(ws);
      ws.ping();
    }
  }

  private presence() {
    this.bus.emit({ kind: 'presence', count: this.live.size });
    if (this.viewers === this.lastViewers) return;
    this.lastViewers = this.viewers;
    this.sendAll(JSON.stringify({ type: 'viewers', count: this.lastViewers } satisfies ServerMessage));
  }

  trimmedTo(seq: number) { this.firstStored = seq; }

  close() {
    this.timers.forEach(clearInterval);
    for (const ws of this.wss.clients) ws.close(1012, 'server restarting');
    this.wss.close();
  }
}
