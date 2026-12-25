import { BALLS_PER_INNINGS } from './types.ts';
import type { Ball, Bucket, MatchResult, PlayerRef, ScoreSnapshot } from './types.ts';
import { fixture, team } from './teams.ts';

/**
 * The scorecard is a fold over deliveries. The server folds to know what to bowl next and to answer
 * questions, the browser folds to draw the screen, and the tests fold to check both.
 */
export interface BatterCard {
  id: string; name: string;
  runs: number; balls: number; fours: number; sixes: number;
  out: string | null;
}
export interface BowlerCard {
  id: string; name: string;
  legalBalls: number; runs: number; wickets: number; maidens: number; dots: number;
}
export interface OverCard {
  over: number; runs: number; wickets: number; bowler: string;
  balls: Ball[]; complete: boolean;
  scoreAfter: { runs: number; wickets: number };
}
export interface InningsCard {
  innings: 1 | 2;
  battingTeam: string; bowlingTeam: string;
  runs: number; wickets: number; legalBalls: number;
  extras: { total: number; wides: number; noBalls: number; byes: number; legByes: number };
  batters: BatterCard[];
  bowlers: BowlerCard[];
  overs: OverCard[];
  fallOfWickets: { wicket: number; runs: number; overs: string; name: string }[];
  partnership: { runs: number; balls: number };
  closed: boolean;
}
export interface MatchCard {
  round: number;
  lastSeq: number;
  innings: InningsCard[];
  target: number | null;
  striker: PlayerRef | null;
  nonStriker: PlayerRef | null;
  bowler: PlayerRef | null;
  freeHit: boolean;
  lastBall: Ball | null;
  result: MatchResult | null;
}

export const oversText = (legalBalls: number) => `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
export const ratePerOver = (runs: number, legalBalls: number) =>
  legalBalls === 0 ? 0 : Math.round((runs * 600) / legalBalls) / 100;
export const strikeRate = (runs: number, balls: number) => (balls === 0 ? 0 : Math.round((runs * 1000) / balls) / 10);

export const bucketFor = (runs: number): Bucket => (runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+');

export function newInnings(innings: 1 | 2, battingTeam: string, bowlingTeam: string): InningsCard {
  return {
    innings, battingTeam, bowlingTeam, runs: 0, wickets: 0, legalBalls: 0,
    extras: { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 },
    batters: [], bowlers: [], overs: [], fallOfWickets: [], partnership: { runs: 0, balls: 0 }, closed: false,
  };
}

export function newMatch(round: number, lastSeq = 0): MatchCard {
  const { battingFirst, bowlingFirst } = fixture(round);
  return {
    round, lastSeq, innings: [newInnings(1, battingFirst, bowlingFirst)], target: null,
    striker: null, nonStriker: null, bowler: null, freeHit: false, lastBall: null, result: null,
  };
}

export const currentInnings = (m: MatchCard): InningsCard => m.innings[m.innings.length - 1]!;

export function snapshot(i: InningsCard): ScoreSnapshot {
  return {
    runs: i.runs, wickets: i.wickets, legalBalls: i.legalBalls,
    overs: oversText(i.legalBalls), runRate: ratePerOver(i.runs, i.legalBalls),
  };
}

function howOut(b: Ball): string {
  const w = b.wicket!;
  const f = w.fielder?.name;
  switch (w.kind) {
    case 'caught': return f === b.bowler.name ? `c & b ${b.bowler.name}` : `c ${f} b ${b.bowler.name}`;
    case 'stumped': return `st ${f} b ${b.bowler.name}`;
    case 'lbw': return `lbw b ${b.bowler.name}`;
    case 'run out': return `run out (${f})`;
    case 'bowled': return `b ${b.bowler.name}`;
  }
}

const batter = (inn: InningsCard, p: PlayerRef): BatterCard => {
  let c = inn.batters.find((x) => x.id === p.id);
  if (!c) inn.batters.push((c = { id: p.id, name: p.name, runs: 0, balls: 0, fours: 0, sixes: 0, out: null }));
  return c;
};

/** Mutates and returns `m`. A ball that belongs to a later round starts a fresh card. */
export function applyBall(m: MatchCard, b: Ball): MatchCard {
  if (b.round !== m.round) m = newMatch(b.round, b.seq - 1);
  if (b.seq <= m.lastSeq) return m;

  let inn = currentInnings(m);
  if (b.innings !== inn.innings) {
    m.innings.push((inn = newInnings(b.innings, b.battingTeam, b.bowlingTeam)));
  }

  const striker = batter(inn, b.striker);
  batter(inn, b.nonStriker);
  let bowler = inn.bowlers.find((x) => x.id === b.bowler.id);
  if (!bowler) {
    inn.bowlers.push((bowler = { ...b.bowler, legalBalls: 0, runs: 0, wickets: 0, maidens: 0, dots: 0 }));
  }

  inn.runs += b.runs;
  inn.partnership.runs += b.runs;
  if (b.isLegal) { inn.legalBalls++; bowler.legalBalls++; }

  if (b.extraType !== 'wide') { striker.balls++; inn.partnership.balls++; }
  striker.runs += b.batRuns;
  if (b.batRuns === 4) striker.fours++;
  if (b.batRuns === 6) striker.sixes++;

  inn.extras.total += b.extras;
  if (b.extraType === 'wide') inn.extras.wides += b.extras;
  if (b.extraType === 'no-ball') inn.extras.noBalls += b.extras;
  if (b.extraType === 'bye') inn.extras.byes += b.extras;
  if (b.extraType === 'leg-bye') inn.extras.legByes += b.extras;

  // Byes and leg-byes are the keeper's problem, not the bowler's.
  const conceded = b.batRuns + (b.extraType === 'wide' || b.extraType === 'no-ball' ? b.extras : 0);
  bowler.runs += conceded;
  if (b.isLegal && b.runs === 0) bowler.dots++;

  if (b.wicket) {
    inn.wickets++;
    batter(inn, b.wicket.playerOut).out = howOut(b);
    if (b.wicket.kind !== 'run out') bowler.wickets++;
    inn.fallOfWickets.push({
      wicket: inn.wickets, runs: inn.runs, overs: oversText(inn.legalBalls), name: b.wicket.playerOut.name,
    });
    inn.partnership = { runs: 0, balls: 0 };
  }

  let over = inn.overs[inn.overs.length - 1];
  if (!over || over.over !== b.over) {
    inn.overs.push((over = {
      over: b.over, runs: 0, wickets: 0, bowler: b.bowler.name, balls: [], complete: false,
      scoreAfter: { runs: 0, wickets: 0 },
    }));
  }
  over.balls.push(b);
  over.runs += b.runs;
  if (b.isWicket) over.wickets++;
  over.scoreAfter = { runs: inn.runs, wickets: inn.wickets };
  if (b.overEnd) {
    over.complete = true;
    const legal = over.balls.filter((x) => x.isLegal).length;
    const offBowler = over.balls.reduce(
      (n, x) => n + x.batRuns + (x.extraType === 'wide' || x.extraType === 'no-ball' ? x.extras : 0), 0);
    if (legal === 6 && offBowler === 0) bowler.maidens++;
  }

  if (b.next) { batter(inn, b.next.striker); batter(inn, b.next.nonStriker); }
  m.striker = b.next?.striker ?? null;
  m.nonStriker = b.next?.nonStriker ?? null;
  m.bowler = b.bowler;
  m.freeHit = b.extraType === 'no-ball' || (b.isFreeHit && !b.isLegal);
  if (b.inningsEnd) {
    inn.closed = true;
    if (b.innings === 1) m.target = inn.runs + 1;
  }
  m.result = b.result;
  m.lastBall = b;
  m.lastSeq = b.seq;
  return m;
}

export const foldBalls = (round: number, balls: Iterable<Ball>): MatchCard => {
  let m = newMatch(round);
  for (const b of balls) m = applyBall(m, b);
  return m;
};

export function inningsEnded(i: InningsCard, target: number | null): boolean {
  return i.wickets >= 10 || i.legalBalls >= BALLS_PER_INNINGS || (target !== null && i.runs >= target);
}

export function resultOf(first: InningsCard, second: InningsCard): MatchResult {
  if (second.runs > first.runs) {
    const left = 10 - second.wickets;
    return { winner: second.battingTeam, text: `${team(second.battingTeam).name} won by ${left} wicket${left === 1 ? '' : 's'}` };
  }
  if (second.runs < first.runs) {
    const by = first.runs - second.runs;
    return { winner: first.battingTeam, text: `${team(first.battingTeam).name} won by ${by} run${by === 1 ? '' : 's'}` };
  }
  return { winner: null, text: 'Match tied' };
}

/** What a chasing side still needs, or null while the first innings is on. */
export function chase(m: MatchCard) {
  const inn = currentInnings(m);
  if (inn.innings !== 2 || m.target === null) return null;
  const need = Math.max(0, m.target - inn.runs);
  const ballsLeft = BALLS_PER_INNINGS - inn.legalBalls;
  return { need, ballsLeft, requiredRate: ballsLeft ? Math.round((need * 600) / ballsLeft) / 100 : 0 };
}
