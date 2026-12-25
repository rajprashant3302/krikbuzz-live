import { useSyncExternalStore } from 'react';
import type { Ball, ChatMessage, InningsSummary, LeaderboardEntry, ServerMessage } from '../../shared/types.ts';
import { applyBall, newMatch } from '../../shared/scorecard.ts';
import type { MatchCard } from '../../shared/scorecard.ts';
import { api } from './api.ts';

export type Link = 'loading' | 'live' | 'reconnecting' | 'offline' | 'failed';
export interface PastResult {
  round: number; result: string; winner: string | null;
  innings: { team: string; runs: number; wickets: number; legalBalls: number }[];
}
const SAVED = 'krikbuzz.balls';

/**
 * The page's copy of the match. It folds the same balls through the same reducer as the server, and
 * its last sequence number is all it needs to pick up again after losing the network.
 */
class Feed {
  card: MatchCard | null = null;
  link: Link = 'loading';
  /** The newest ball that arrived live. Replayed balls update the score without replaying the show. */
  fresh: Ball | null = null;
  caughtUp = 0;
  viewers = 0;
  chat: ChatMessage[] | null = null;
  boards: { match: LeaderboardEntry[]; overall: LeaderboardEntry[] } | null = null;
  summaries: InningsSummary[] = [];
  results: PastResult[] = [];
  lastOver: { round: number; innings: number; over: number; runs: number } | null = null;

  private version = 0;
  private subs = new Set<() => void>();
  private queued = false;
  private ws: WebSocket | null = null;
  private tries = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private replaying = false;
  private replayed = 0;

  subscribe = (fn: () => void) => { this.subs.add(fn); return () => { this.subs.delete(fn); }; };
  snapshot = () => this.version;
  private changed() {
    this.version++;
    if (this.queued) return;
    this.queued = true;
    setTimeout(() => { this.queued = false; this.subs.forEach((f) => f()); });
  }

  start() {
    this.restore();
    void this.load();
    addEventListener('online', () => this.reconnectNow());
    addEventListener('offline', () => { this.link = 'offline'; this.ws?.close(); this.changed(); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.save();
      else if (this.ws?.readyState !== WebSocket.OPEN) this.reconnectNow();
    });
    addEventListener('pagehide', () => this.save());
  }

  async load() {
    try {
      const { balls } = await api<{ balls: Ball[] }>('/matches/demo/balls');
      let card = newMatch(balls[0]?.round ?? 1, (balls[0]?.seq ?? 1) - 1);
      for (const b of balls) card = applyBall(card, b);
      this.card = card;
      this.changed();
      this.connect();
      void this.loadHistory();
    } catch {
      this.link = navigator.onLine === false ? 'offline' : this.card ? 'reconnecting' : 'failed';
      this.changed();
      this.scheduleRetry();
    }
  }

  private async loadHistory() {
    try {
      const h = await api<{ summaries: InningsSummary[]; results: PastResult[] }>('/matches/demo/history');
      this.summaries = h.summaries;
      this.results = h.results;
      this.changed();
    } catch { /* The scorecard is complete without it. */ }
  }

  async loadChat() {
    const { messages } = await api<{ messages: ChatMessage[] }>('/matches/demo/chat');
    const known = new Set(messages.map((m) => m.id));
    this.chat = [...messages, ...(this.chat ?? []).filter((m) => !known.has(m.id))].sort((a, b) => a.id - b.id);
    this.changed();
  }

  retryNow = () => { this.link = 'loading'; this.changed(); this.reconnectNow(); };
  private reconnectNow() {
    clearTimeout(this.retry);
    this.tries = 0;
    if (this.card && this.card.lastSeq > 0) this.connect();
    else void this.load();
  }

  private connect() {
    clearTimeout(this.retry);
    if (this.ws) { this.ws.onclose = null; this.ws.onmessage = null; this.ws.close(); }
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?matchId=demo&since=${this.card?.lastSeq ?? 0}`;
    const ws = (this.ws = new WebSocket(url));
    this.replaying = true;
    this.replayed = 0;
    ws.onmessage = (e) => { this.alive(); this.receive(JSON.parse(e.data)); };
    ws.onclose = () => {
      clearTimeout(this.watchdog);
      this.link = navigator.onLine === false ? 'offline' : 'reconnecting';
      this.changed();
      this.scheduleRetry();
    };
    this.alive();
  }

  /** A phone can lose signal without the socket noticing. A match this busy is never quiet for long. */
  private alive() {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.ws?.close(), 9000);
  }

  private scheduleRetry() {
    clearTimeout(this.retry);
    // Random spread, so that a server restart is not followed by everybody arriving in the same instant.
    const wait = Math.min(15_000, 500 * 2 ** this.tries++) * (0.5 + Math.random());
    this.retry = setTimeout(() => (this.card?.lastSeq ? this.connect() : void this.load()), wait);
  }

  private receive(m: ServerMessage) {
    switch (m.type) {
      case 'hello':
        this.viewers = m.viewers;
        if (this.card && m.latestSeq < this.card.lastSeq) this.card = newMatch(1);
        break;
      case 'live':
        this.replaying = false;
        this.tries = 0;
        this.link = 'live';
        this.caughtUp = this.replayed;
        if (this.replayed > 1) setTimeout(() => { this.caughtUp = 0; this.changed(); }, 3500);
        if (this.chat) void this.loadChat().catch(() => {});
        break;
      case 'ball':
        this.card = applyBall(this.card ?? newMatch(m.round, m.seq - 1), m);
        if (this.replaying) this.replayed++;
        else this.fresh = m;
        if (m.overEnd) this.save();
        if (m.result) setTimeout(() => void this.loadHistory(), 1500);
        break;
      case 'commentary': {
        const b = this.card?.innings.flatMap((i) => i.overs).findLast((o) => o.balls[0]!.seq <= m.seq)?.balls.find((x) => x.seq === m.seq);
        if (b) { b.commentary = m.text; b.commentarySource = m.source; }
        break;
      }
      case 'chat':
        if (this.chat && !this.chat.some((c) => c.id === m.message.id)) this.chat = [...this.chat, m.message].slice(-200);
        break;
      case 'over': this.lastOver = m; break;
      case 'leaderboard': this.boards = { match: m.match, overall: m.overall }; break;
      case 'summary': this.summaries = [m, ...this.summaries.filter((s) => s.round !== m.round || s.innings !== m.innings)]; break;
      case 'viewers': this.viewers = m.count; break;
    }
    this.changed();
  }

  private save() {
    if (!this.card) return;
    try { localStorage.setItem(SAVED, JSON.stringify(this.card.innings.flatMap((i) => i.overs.flatMap((o) => o.balls)))); } catch { /* full or blocked */ }
  }
  private restore() {
    try {
      const balls = JSON.parse(localStorage.getItem(SAVED) ?? '[]') as Ball[];
      if (!balls.length) return;
      let card = newMatch(balls[0]!.round, balls[0]!.seq - 1);
      for (const b of balls) card = applyBall(card, b);
      this.card = card;
    } catch { localStorage.removeItem(SAVED); }
  }
}

export const feed = new Feed();
export function useFeed() {
  useSyncExternalStore(feed.subscribe, feed.snapshot);
  return feed;
}
