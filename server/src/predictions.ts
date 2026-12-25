import { BUCKETS, OVERS_PER_INNINGS } from '../../shared/types.ts';
import type { Ball, Bucket, LeaderboardEntry, Prediction } from '../../shared/types.ts';
import { bucketFor } from '../../shared/scorecard.ts';
import { MATCH_ID } from './config.ts';
import type { Db, Queryable } from './db.ts';
import { HttpError } from './http.ts';

/** 10 for the right bucket, 3 for a neighbouring one. */
export function pointsFor(guess: Bucket, actual: Bucket): number {
  return [10, 3, 0][Math.abs(BUCKETS.indexOf(guess) - BUCKETS.indexOf(actual))]!;
}

export interface Position { round: number; innings: number; current_over: number; innings_closed: boolean; last_seq: number }

/** An over is open until its first ball is stored. */
export function isOpen(p: Position, innings: number, over: number): boolean {
  if (innings !== p.innings) return innings > p.innings;
  return over > p.current_over && !p.innings_closed;
}

/** The over the app asks fans about, or null while the last over of a match is on. */
export function nextOver(p: Position): { round: number; innings: number; over: number } | null {
  if (!p.innings_closed && p.current_over + 1 < OVERS_PER_INNINGS) {
    return { round: p.round, innings: p.innings, over: p.current_over + 1 };
  }
  return p.innings === 1 ? { round: p.round, innings: 2, over: 0 } : null;
}

export const position = async (q: Queryable, lock = ''): Promise<Position> =>
  (await q.query<Position>(
    `SELECT round, innings, current_over, innings_closed, last_seq FROM matches WHERE id = $1 ${lock}`, [MATCH_ID]))[0]!;

export async function place(db: Db, userId: number, innings: number, over: number, bucket: Bucket): Promise<Prediction> {
  return db.tx(async (q) => {
    // Storing a ball updates this row, so while the share lock is held the over cannot start.
    const p = await position(q, 'FOR SHARE');
    if (!isOpen(p, innings, over)) throw new HttpError(409, 'over_locked', 'That over has already started.');
    const rows = await q.query(
      `INSERT INTO predictions (match_id, user_id, round, innings, over_no, bucket)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING user_id`,
      [MATCH_ID, userId, p.round, innings, over, BUCKETS.indexOf(bucket)]);
    if (!rows.length) throw new HttpError(409, 'already_predicted', 'You have already called this over.');
    return { round: p.round, innings, over, bucket, points: null, status: 'open', overRuns: null };
  });
}

/** Runs in the same transaction that stores the last ball of the over, so points and ball appear together. */
export async function settle(q: Queryable, ball: Ball): Promise<{ overRuns: number; scored: number } | null> {
  if (!ball.overEnd) return null;
  const [sum] = await q.query(
    `SELECT sum(runs)::int AS runs FROM balls
     WHERE match_id = $1 AND round = $2 AND innings = $3 AND over_no = $4 AND seq > $5`,
    [ball.matchId, ball.round, ball.innings, ball.over, ball.seq - 60]);
  const overRuns: number = sum!.runs;
  const scored = await q.query(
    `UPDATE predictions SET status = 'scored', over_runs = $5,
       points = CASE abs(bucket - $6::int) WHEN 0 THEN 10 WHEN 1 THEN 3 ELSE 0 END
     WHERE match_id = $1 AND round = $2 AND innings = $3 AND over_no = $4 AND status = 'open' RETURNING user_id`,
    [ball.matchId, ball.round, ball.innings, ball.over, overRuns, BUCKETS.indexOf(bucketFor(overRuns))]);
  if (ball.inningsEnd) {
    // Overs that will never be bowled count for nothing, for or against.
    await q.query(
      `UPDATE predictions SET status = 'void' WHERE match_id = $1 AND round = $2 AND innings = $3 AND status = 'open'`,
      [ball.matchId, ball.round, ball.innings]);
  }
  return { overRuns, scored: scored.length };
}

const BOARD = `
  SELECT rank() OVER (ORDER BY points DESC, exact DESC)::int AS rank, *
  FROM (
    SELECT u.id AS "userId", u.name, coalesce(sum(p.points), 0)::int AS points,
      count(*)::int AS predictions, (count(*) FILTER (WHERE p.points = 10))::int AS exact
    FROM predictions p JOIN users u ON u.id = p.user_id
    WHERE p.match_id = $1 AND p.status <> 'void' AND ($2::int IS NULL OR p.round = $2)
    GROUP BY u.id, u.name
  ) t`;

export const leaderboard = (q: Queryable, round: number | null, limit = 50): Promise<LeaderboardEntry[]> =>
  q.query(`${BOARD} ORDER BY rank, name LIMIT ${limit}`, [MATCH_ID, round]) as Promise<any>;

export async function standing(q: Queryable, round: number | null, userId: number): Promise<LeaderboardEntry | null> {
  const rows = await q.query(`SELECT * FROM (${BOARD}) b WHERE "userId" = $3`, [MATCH_ID, round, userId]);
  return (rows[0] as any) ?? null;
}

export async function mine(q: Queryable, userId: number, round: number): Promise<Prediction[]> {
  const rows = await q.query(
    `SELECT round, innings, over_no, bucket, points, status, over_runs FROM predictions
     WHERE match_id = $1 AND user_id = $2 AND round = $3 ORDER BY innings DESC, over_no DESC`,
    [MATCH_ID, userId, round]);
  return rows.map((r) => ({
    round: r.round, innings: r.innings, over: r.over_no, bucket: BUCKETS[r.bucket]!,
    points: r.points, status: r.status, overRuns: r.over_runs,
  }));
}
