import type { Ball, ServerMessage } from '../../shared/types.ts';
import { applyBall, bucketFor, foldBalls, newMatch } from '../../shared/scorecard.ts';
import type { MatchCard } from '../../shared/scorecard.ts';
import type { Bus } from './bus.ts';
import { MATCH_ID, config } from './config.ts';
import type { Db } from './db.ts';
import type { Hub } from './hub.ts';
import { leaderboard, settle } from './predictions.ts';
import { bowl } from './simulator.ts';
import type { Forced, Rng } from './simulator.ts';
import { ballsOfRound, firstSeq } from './store.ts';

const LEASE_SECONDS = 6;
class LostLease extends Error {}

/**
 * Bowls the demo match. Any number of instances can run one; whoever holds the lease on the match row
 * bowls. The lease is checked and renewed by the same UPDATE that hands out the next sequence number,
 * so two instances can never store the same ball.
 */
export class Engine {
  private card: MatchCard | null = null;
  private timer: NodeJS.Timeout | null = null;
  private due = 0;
  private busy: Promise<unknown> = Promise.resolve();
  private stopped = false;
  /** Runs on the bowling instance after each ball is stored and sent. Must not block. */
  onBall: (ball: Ball, card: MatchCard) => void = () => {};
  /** Runs when this instance takes over bowling. */
  onLead: (card: MatchCard) => void = () => {};
  private db: Db;
  private bus: Bus;
  private hub: Hub;
  private rng: Rng;

  constructor(db: Db, bus: Bus, hub: Hub, rng: Rng = Math.random) {
    this.db = db;
    this.bus = bus;
    this.hub = hub;
    this.rng = rng;
    bus.on((e) => {
      if (e.kind !== 'simulate' || !this.card) return;
      // Restart the clock too, so that a ball bowled on request is not trodden on by the next one.
      if (this.timer) clearTimeout(this.timer);
      void this.enqueue(e.outcome ?? undefined).then(() => this.schedule(Date.now() + config.ballEveryMs));
    });
  }

  get leading() { return this.card !== null; }

  start() {
    this.due = Date.now();
    this.loop();
  }

  private loop = () => {
    if (this.stopped) return;
    void this.enqueue().finally(() => {
      if (this.stopped) return;
      const every = this.leading ? config.ballEveryMs : 1000;
      // Keep to the timetable instead of drifting by however long each write took.
      this.due = Math.max(this.due + every, Date.now() + 50);
      if (this.due > Date.now() + every) this.due = Date.now() + every;
      this.schedule(this.due);
    });
  };

  private schedule(at: number) {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.due = at;
    this.timer = setTimeout(this.loop, at - Date.now());
  }

  private enqueue(force?: Forced) {
    const run = this.busy.then(() => this.step(force)).catch((e) => {
      this.card = null;
      if (!(e instanceof LostLease)) console.error('ball not stored, will retry:', e.message);
    });
    this.busy = run;
    return run;
  }

  private async step(force?: Forced) {
    if (this.stopped) return;
    if (!this.card && !(await this.takeLease())) return;
    const card = this.card!;
    const ball = bowl(card, MATCH_ID, this.rng, force);

    const settled = await this.db.tx(async (q) => {
      const rows = await q.query(
        `UPDATE matches SET last_seq = $2, round = $3, innings = $4, current_over = $5, innings_closed = $6,
           lease_until = now() + interval '${LEASE_SECONDS} seconds'
         WHERE id = $1 AND leader = $7 AND last_seq = $2 - 1 RETURNING id`,
        [MATCH_ID, ball.seq, ball.round, ball.innings, ball.over, ball.inningsEnd, this.bus.id]);
      if (!rows.length) throw new LostLease();
      await q.query(
        'INSERT INTO balls (match_id, seq, round, innings, over_no, runs, payload) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)',
        [MATCH_ID, ball.seq, ball.round, ball.innings, ball.over, ball.runs, JSON.stringify(ball)]);
      return settle(q, ball);
    });

    this.card = applyBall(card, ball);
    this.bus.broadcast(ball);
    if (settled) {
      const runs = settled.overRuns;
      this.bus.broadcast({ type: 'over', round: ball.round, innings: ball.innings, over: ball.over, runs, bucket: bucketFor(runs) });
      if (settled.scored) void this.publishLeaderboard(ball.round);
    }
    if (ball.result) void this.finishRound(ball, this.card);
    // The ball is stored and sent. Nothing that happens to it afterwards may stop the next one.
    try { this.onBall(ball, this.card); } catch (e) { console.error('after-ball work failed:', e); }
  }

  private async takeLease(): Promise<boolean> {
    const [row] = await this.db.query(
      `UPDATE matches SET leader = $2, lease_until = now() + interval '${LEASE_SECONDS} seconds'
       WHERE id = $1 AND (leader = $2 OR leader IS NULL OR lease_until < now()) RETURNING last_seq, round`,
      [MATCH_ID, this.bus.id]);
    if (!row) {
      const [m] = await this.db.query('SELECT last_seq FROM matches WHERE id = $1', [MATCH_ID]);
      this.hub.checkGap(m!.last_seq);
      return false;
    }
    this.hub.checkGap(row.last_seq);
    this.card = row.last_seq === 0 ? newMatch(1) : foldBalls(row.round, await ballsOfRound(this.db, MATCH_ID, row.round));
    console.log(`bowling from seq ${row.last_seq + 1}, round ${row.round}`);
    this.onLead(this.card);
    return true;
  }

  async publishLeaderboard(round: number) {
    try {
      const [match, overall] = await Promise.all([leaderboard(this.db, round, 20), leaderboard(this.db, null, 20)]);
      this.bus.broadcast({ type: 'leaderboard', round, match, overall } satisfies ServerMessage);
    } catch (e) {
      console.error('leaderboard not published:', (e as Error).message);
    }
  }

  private async finishRound(ball: Ball, card: MatchCard) {
    try {
      const innings = card.innings.map((i) => ({
        team: i.battingTeam, runs: i.runs, wickets: i.wickets, legalBalls: i.legalBalls,
      }));
      await this.db.query(
        'INSERT INTO results (match_id, round, data) VALUES ($1, $2, $3::jsonb) ON CONFLICT DO NOTHING',
        [MATCH_ID, ball.round, JSON.stringify({ innings, result: ball.result!.text, winner: ball.result!.winner })]);
      if (config.keepRounds > 0) {
        await this.db.query('DELETE FROM balls WHERE match_id = $1 AND round <= $2', [MATCH_ID, ball.round - config.keepRounds]);
        this.hub.trimmedTo(await firstSeq(this.db, MATCH_ID));
      }
    } catch (e) {
      console.error('result not saved:', (e as Error).message);
    }
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.busy;
    // Hand over at once instead of making the other instance wait for the lease to run out.
    await this.db.query('UPDATE matches SET leader = NULL WHERE id = $1 AND leader = $2', [MATCH_ID, this.bus.id]).catch(() => {});
  }
}
