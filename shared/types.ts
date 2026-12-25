export type Bucket = '0-5' | '6-10' | '11+';
export const BUCKETS: readonly Bucket[] = ['0-5', '6-10', '11+'];

export const OVERS_PER_INNINGS = 20;
export const BALLS_PER_INNINGS = OVERS_PER_INNINGS * 6;

export type ExtraKind = 'wide' | 'no-ball' | 'bye' | 'leg-bye';
export type WicketKind = 'bowled' | 'caught' | 'lbw' | 'run out' | 'stumped';

export interface PlayerRef { id: string; name: string }

export interface Shot {
  name: string;
  /** Degrees clockwise from "straight back past the bowler", seen from above. */
  angle: number;
  /** 0 is the batter, 1 is the rope. A six lands beyond 1. */
  distance: number;
  zone: string;
}

export interface ScoreSnapshot {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
}

export interface MatchResult { winner: string | null; text: string }

/** One delivery. Everything else in the app (score, cards, answers) is derived from these. */
export interface Ball {
  type: 'ball';
  matchId: string;
  seq: number;
  /** The demo loops forever; each full match it plays is a round. */
  round: number;
  innings: 1 | 2;
  /** Zero-based, as in "14.3". */
  over: number;
  ball: number;
  label: string;
  battingTeam: string;
  bowlingTeam: string;
  striker: PlayerRef;
  nonStriker: PlayerRef;
  bowler: PlayerRef;
  /** Total added to the team score. Always batRuns + extras. */
  runs: number;
  batRuns: number;
  extras: number;
  extraType: ExtraKind | null;
  isLegal: boolean;
  isWicket: boolean;
  isFreeHit: boolean;
  wicket: { kind: WicketKind; playerOut: PlayerRef; fielder: PlayerRef | null } | null;
  delivery: { length: string; line: string; kph: number };
  shot: Shot | null;
  /** Who stands where for the next delivery. Null once the innings is over. */
  next: { striker: PlayerRef; nonStriker: PlayerRef } | null;
  score: ScoreSnapshot;
  target: number | null;
  overEnd: boolean;
  inningsEnd: boolean;
  result: MatchResult | null;
  commentary: string | null;
  commentarySource: 'ai' | 'auto' | null;
  /** Epoch milliseconds when the server stored it. */
  ts: number;
}

export interface ChatMessage {
  id: number;
  user: { id: number; name: string };
  text: string;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: number;
  name: string;
  points: number;
  predictions: number;
  exact: number;
}

export interface Prediction {
  round: number;
  innings: number;
  over: number;
  bucket: Bucket;
  points: number | null;
  status: 'open' | 'scored' | 'void';
  overRuns: number | null;
}

export interface InningsSummary {
  round: number;
  innings: number;
  summary: string;
  highlights: string[];
  source: 'ai' | 'auto';
}

export interface User { id: number; email: string; name: string; role: 'fan' | 'admin' }

export type ServerMessage =
  | { type: 'hello'; matchId: string; latestSeq: number; firstSeq: number; viewers: number }
  | { type: 'live'; latestSeq: number }
  | Ball
  | { type: 'commentary'; seq: number; text: string; source: 'ai' | 'auto' }
  | { type: 'chat'; message: ChatMessage }
  | { type: 'over'; round: number; innings: number; over: number; runs: number; bucket: Bucket }
  | { type: 'leaderboard'; round: number; match: LeaderboardEntry[]; overall: LeaderboardEntry[] }
  | ({ type: 'summary' } & InningsSummary)
  | { type: 'viewers'; count: number };
