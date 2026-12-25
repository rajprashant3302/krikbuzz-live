import { OVERS_PER_INNINGS } from '../../shared/types.ts';
import type { Ball, ExtraKind, PlayerRef, Shot, WicketKind } from '../../shared/types.ts';
import { chase, currentInnings, inningsEnded, newInnings, newMatch, resultOf, snapshot } from '../../shared/scorecard.ts';
import type { MatchCard } from '../../shared/scorecard.ts';
import { player, team } from '../../shared/teams.ts';
import type { Player } from '../../shared/teams.ts';

export type Rng = () => number;
export const FORCED = ['dot', 'single', 'four', 'six', 'wicket', 'wide', 'no-ball'] as const;
export type Forced = (typeof FORCED)[number];

/** Small seedable generator (mulberry32) so tests can replay a match exactly. */
export function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(rng: Rng, xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
function weighted<T>(rng: Rng, options: readonly (readonly [T, number])[]): T {
  let r = rng() * options.reduce((n, [, w]) => n + w, 0);
  for (const [v, w] of options) if ((r -= w) < 0) return v;
  return options[options.length - 1]![0];
}
const ref = (p: PlayerRef): PlayerRef => ({ id: p.id, name: p.name });

/**
 * Four overs a bowler, nobody bowls two in a row. The feasibility check stops the captain from
 * reaching the 19th over with only one bowler left who still has two to bowl.
 */
export function chooseBowler(m: MatchCard, rng: Rng): Player {
  const inn = currentInnings(m);
  const bowled = Math.floor(inn.legalBalls / 6);
  const last = bowled === 0 ? null : inn.overs[inn.overs.length - 1]!.balls[0]!.bowler.id;
  const left = (p: Player) => 4 - Math.ceil((inn.bowlers.find((b) => b.id === p.id)?.legalBalls ?? 0) / 6);
  const squad = team(inn.bowlingTeam).players.filter((p) => p.bowl > 0.4);
  const after = OVERS_PER_INNINGS - bowled - 1;

  const options = squad.filter((p) => {
    if (p.id === last || left(p) < 1) return false;
    const cover = squad.reduce((n, q) => {
      const slots = q.id === p.id ? Math.floor(after / 2) : Math.ceil(after / 2);
      return n + Math.min(left(q) - (q.id === p.id ? 1 : 0), slots);
    }, 0);
    return cover >= after;
  });
  const early = bowled < 6 || bowled >= 16;
  return weighted(rng, options.map((p) => [p, p.bowl ** 2 * (early === p.pace ? 2 : 1)] as const));
}

type Outcome =
  | { kind: 'runs'; runs: 0 | 1 | 2 | 3 | 4 | 6 }
  | { kind: 'wicket' }
  | { kind: 'extra'; extra: ExtraKind };

function chooseOutcome(m: MatchCard, bat: Player, bowl: Player, rng: Rng): Outcome {
  const inn = currentInnings(m);
  const over = Math.floor(inn.legalBalls / 6);
  const settled = Math.min(1, (inn.batters.find((b) => b.id === bat.id)?.balls ?? 0) / 20);
  const c = chase(m);
  const push = c ? Math.min(1.5, Math.max(0.75, c.requiredRate / 8.5)) : over >= 15 ? 1.35 : 1;
  const skill = 0.55 + bat.bat * 0.6 + settled * 0.15;
  const threat = 0.55 + bowl.bowl * 0.6;
  const field = over < 6 ? 1.2 : over < 15 ? 0.85 : 1.1;

  return weighted<Outcome>(rng, [
    [{ kind: 'runs', runs: 0 }, (0.33 * threat) / (skill * push)],
    [{ kind: 'runs', runs: 1 }, 0.38],
    [{ kind: 'runs', runs: 2 }, 0.075],
    [{ kind: 'runs', runs: 3 }, 0.005],
    [{ kind: 'runs', runs: 4 }, (0.115 * skill * field * push) / threat],
    [{ kind: 'runs', runs: 6 }, (0.05 * skill * push * push) / threat],
    [{ kind: 'wicket' }, m.freeHit ? 0.004 : (0.045 * threat * push) / skill],
    [{ kind: 'extra', extra: 'wide' }, 0.032],
    [{ kind: 'extra', extra: 'no-ball' }, 0.006],
    [{ kind: 'extra', extra: 'leg-bye' }, 0.01],
    [{ kind: 'extra', extra: 'bye' }, 0.004],
  ]);
}

function forcedOutcome(f: Forced): Outcome {
  switch (f) {
    case 'dot': return { kind: 'runs', runs: 0 };
    case 'single': return { kind: 'runs', runs: 1 };
    case 'four': return { kind: 'runs', runs: 4 };
    case 'six': return { kind: 'runs', runs: 6 };
    case 'wicket': return { kind: 'wicket' };
    default: return { kind: 'extra', extra: f };
  }
}

/** Stroke name and the arc it goes through for a right-hander. Positive angles are the off side. */
const STROKES: Record<string, [name: string, from: number, to: number][]> = {
  ground: [
    ['straight drive', -10, 12], ['cover drive', 42, 66], ['square cut', 80, 102], ['late cut', 125, 150],
    ['flick', -72, -40], ['pull', -98, -70], ['sweep', -118, -92], ['glance', -150, -125],
    ['on drive', -36, -14], ['back-foot punch', 55, 80],
  ],
  air: [
    ['lofted straight drive', -12, 12], ['inside-out drive', 35, 62], ['slog sweep', -88, -52],
    ['pull', -100, -68], ['pick-up over the leg side', -66, -34], ['upper cut', 100, 140],
  ],
  soft: [
    ['defensive push', -30, 40], ['dab', 100, 140], ['nudge', -90, -45], ['tuck off the hip', -120, -80],
    ['push', 15, 60],
  ],
};

export function zoneFor(angle: number, leftHanded: boolean, distance: number): string {
  const a = leftHanded ? -angle : angle;
  const deep = distance > 0.62;
  const s = Math.abs(a);
  if (s <= 12) return deep ? 'the sightscreen' : 'the bowler';
  if (a > 0) {
    if (a <= 36) return deep ? 'long-off' : 'mid-off';
    if (a <= 72) return deep ? 'deep extra cover' : 'cover';
    if (a <= 106) return deep ? 'deep point' : 'point';
    return deep ? 'deep third' : 'short third';
  }
  if (s <= 36) return deep ? 'long-on' : 'mid-on';
  if (s <= 72) return deep ? 'deep mid-wicket' : 'mid-wicket';
  if (s <= 110) return deep ? 'deep square leg' : 'square leg';
  return deep ? 'fine leg' : 'short fine leg';
}

function playShot(kind: 'ground' | 'air' | 'soft', bat: Player, near: number, far: number, rng: Rng): Shot {
  const [name, from, to] = pick(rng, STROKES[kind]!);
  const raw = from + rng() * (to - from);
  const angle = Math.round(bat.leftHanded ? -raw : raw);
  const distance = Math.round((near + rng() * (far - near)) * 100) / 100;
  return { name, angle, distance, zone: zoneFor(angle, bat.leftHanded, distance) };
}

const LENGTHS = [['good length', 5], ['back of a length', 3], ['full', 3], ['short', 2], ['yorker', 1.2]] as const;
const LINES = [['outside off', 5], ['on off stump', 3], ['on middle', 2.4], ['on leg stump', 1.4]] as const;

/** Bowls one delivery from state `m`. Pure apart from `rng`; the caller stores the ball and folds it in. */
export function bowl(m: MatchCard, matchId: string, rng: Rng, force?: Forced, now = Date.now()): Ball {
  if (m.result) m = newMatch(m.round + 1, m.lastSeq);
  let inn = currentInnings(m);
  if (inn.closed) {
    // Shallow copies: the caller's state still only changes through applyBall.
    inn = newInnings(2, inn.bowlingTeam, inn.battingTeam);
    m = { ...m, innings: [...m.innings, inn], striker: null, nonStriker: null, bowler: null, freeHit: false };
  }

  const batting = team(inn.battingTeam);
  const fielding = team(inn.bowlingTeam);
  const striker = player(m.striker?.id ?? batting.players[0]!.id);
  const nonStriker = player(m.nonStriker?.id ?? batting.players[1]!.id);
  const over = Math.floor(inn.legalBalls / 6);
  const legalInOver = inn.legalBalls % 6;
  const midOver = inn.overs[inn.overs.length - 1]?.over === over;
  const bowler = midOver ? player(m.bowler!.id) : chooseBowler(m, rng);
  const outcome = force ? forcedOutcome(force) : chooseOutcome(m, striker, bowler, rng);

  let batRuns = 0;
  let extras = 0;
  let extraType: ExtraKind | null = null;
  let shot: Shot | null = null;
  let wicket: Ball['wicket'] = null;
  let length: string = weighted(rng, LENGTHS);
  let line: string = weighted(rng, LINES);
  /** Runs the batters physically ran, which is what decides who is on strike. */
  let ran = 0;

  if (outcome.kind === 'runs') {
    batRuns = outcome.runs;
    ran = batRuns < 4 ? batRuns : 0;
    if (batRuns === 6) shot = playShot('air', striker, 1.08, 1.32, rng);
    else if (batRuns === 4) shot = playShot('ground', striker, 1, 1, rng);
    else if (batRuns >= 2) shot = playShot('ground', striker, 0.68, 0.93, rng);
    else if (batRuns === 1) shot = playShot(rng() < 0.5 ? 'soft' : 'ground', striker, 0.35, 0.85, rng);
    else if (rng() < 0.65) shot = playShot('soft', striker, 0.1, 0.38, rng);
  } else if (outcome.kind === 'extra') {
    extraType = outcome.extra;
    if (extraType === 'wide') {
      extras = 1;
      line = rng() < 0.6 ? 'wide of off' : 'down the leg side';
    } else if (extraType === 'no-ball') {
      extras = 1;
      batRuns = weighted(rng, [[0, 4], [1, 4], [4, 1.5], [6, 1]] as const);
      ran = batRuns === 1 ? 1 : 0;
      if (batRuns) shot = playShot(batRuns === 6 ? 'air' : 'ground', striker, batRuns === 6 ? 1.1 : batRuns === 4 ? 1 : 0.5, batRuns === 6 ? 1.3 : batRuns === 4 ? 1 : 0.8, rng);
    } else {
      extras = weighted(rng, [[1, 8], [2, 1], [4, 1.2]] as const);
      ran = extras < 4 ? extras : 0;
      line = extraType === 'leg-bye' ? 'on leg stump' : line;
    }
  } else {
    const keeper = fielding.players.find((p) => p.keeper)!;
    const kind: WicketKind = m.freeHit
      ? 'run out'
      : weighted(rng, [
          ['caught', 58], ['bowled', 19], ['lbw', 11], ['run out', 6], ['stumped', bowler.pace ? 0 : 6],
        ] as const);
    let fielder: PlayerRef | null = null;
    if (kind === 'caught') {
      const behind = rng() < 0.22;
      fielder = behind ? ref(keeper) : ref(pick(rng, fielding.players.filter((p) => !p.keeper)));
      shot = behind
        ? { name: 'edge', angle: 180, distance: 0.12, zone: 'behind the stumps' }
        : fielder.id === bowler.id
          ? { name: 'chip', angle: 0, distance: 0.25, zone: 'the bowler' }
          : playShot('air', striker, 0.55, 0.96, rng);
    } else if (kind === 'run out') {
      fielder = ref(pick(rng, fielding.players.filter((p) => p.id !== bowler.id)));
      shot = playShot('soft', striker, 0.3, 0.6, rng);
    } else if (kind === 'stumped') fielder = ref(keeper);
    else if (kind === 'bowled') line = pick(rng, ['on off stump', 'on middle', 'on leg stump']);
    else line = pick(rng, ['on middle', 'on leg stump']);
    if (kind === 'lbw' && length === 'short') length = 'good length';
    wicket = { kind, playerOut: ref(striker), fielder };
  }

  const isLegal = extraType !== 'wide' && extraType !== 'no-ball';
  const ballNo = legalInOver + 1;
  const ball: Ball = {
    type: 'ball', matchId, seq: m.lastSeq + 1, round: m.round, innings: inn.innings, over, ball: ballNo,
    label: `${over}.${ballNo}`, battingTeam: inn.battingTeam, bowlingTeam: inn.bowlingTeam,
    striker: ref(striker), nonStriker: ref(nonStriker), bowler: ref(bowler),
    runs: batRuns + extras, batRuns, extras, extraType, isLegal, isWicket: wicket !== null, isFreeHit: m.freeHit, wicket,
    delivery: { length, line, kph: Math.round(bowler.pace ? 126 + rng() * 21 : 79 + rng() * 16) },
    shot, next: null, score: snapshot(inn), target: m.target,
    overEnd: false, inningsEnd: false, result: null, commentary: null, commentarySource: null, ts: now,
  };

  const innAfter = {
    ...inn,
    runs: inn.runs + ball.runs,
    wickets: inn.wickets + (wicket ? 1 : 0),
    legalBalls: inn.legalBalls + (isLegal ? 1 : 0),
  };
  ball.score = snapshot(innAfter);
  ball.inningsEnd = inningsEnded(innAfter, m.target);
  ball.overEnd = (isLegal && ballNo === 6) || ball.inningsEnd;
  if (ball.inningsEnd) {
    if (inn.innings === 2) ball.result = resultOf(m.innings[0]!, innAfter);
    return ball;
  }

  let onStrike: PlayerRef = ref(striker);
  let other: PlayerRef = ref(nonStriker);
  if (wicket) {
    const used = new Set([striker.id, nonStriker.id, ...inn.batters.map((b) => b.id)]);
    onStrike = ref(batting.players.find((p) => !used.has(p.id))!);
  } else if (ran % 2 === 1) [onStrike, other] = [other, onStrike];
  if (ball.overEnd) [onStrike, other] = [other, onStrike];
  ball.next = { striker: onStrike, nonStriker: other };
  return ball;
}

