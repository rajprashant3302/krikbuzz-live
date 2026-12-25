import type { Ball } from '../../shared/types.ts';
import type { Queryable } from './db.ts';

const toBall = (r: Record<string, any>): Ball => ({
  ...r.payload, commentary: r.commentary, commentarySource: r.commentary_source,
});

export async function ballsSince(db: Queryable, matchId: string, since: number): Promise<Ball[]> {
  const rows = await db.query(
    'SELECT payload, commentary, commentary_source FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq',
    [matchId, since]);
  return rows.map(toBall);
}

export async function ballsOfRound(db: Queryable, matchId: string, round: number): Promise<Ball[]> {
  const rows = await db.query(
    'SELECT payload, commentary, commentary_source FROM balls WHERE match_id = $1 AND round = $2 ORDER BY seq',
    [matchId, round]);
  return rows.map(toBall);
}

export async function firstSeq(db: Queryable, matchId: string): Promise<number> {
  return (await db.query('SELECT min(seq) AS seq FROM balls WHERE match_id = $1', [matchId]))[0]?.seq ?? 1;
}
