import type { InningsCard, MatchCard } from '../../shared/scorecard.ts';
import { oversText, ratePerOver } from '../../shared/scorecard.ts';
import { team } from '../../shared/teams.ts';
import type { InningsSummary } from '../../shared/types.ts';
import type { Bus } from './bus.ts';
import { MATCH_ID } from './config.ts';
import type { Db } from './db.ts';
import { ungrounded } from './grounding.ts';
import type { Llm } from './llm.ts';

function keyFacts(i: InningsCard, m: MatchCard) {
  const bat = i.batters.toSorted((a, b) => b.runs - a.runs).slice(0, 3);
  const bowl = i.bowlers.toSorted((a, b) => b.wickets - a.wickets || a.runs - b.runs).slice(0, 2);
  const big = i.overs.toSorted((a, b) => b.runs - a.runs)[0]!;
  const powerplay = i.overs.filter((o) => o.over < 6);
  return { bat, bowl, big, powerplay, result: i.innings === 2 ? m.result?.text ?? null : null };
}

export function factSheet(i: InningsCard, m: MatchCard): string {
  const f = keyFacts(i, m);
  return [
    `Innings ${i.innings}: ${team(i.battingTeam).name} ${i.runs}/${i.wickets} in ${oversText(i.legalBalls)} overs, run rate ${ratePerOver(i.runs, i.legalBalls)}`,
    i.innings === 2 ? `Target: ${m.target}` : '',
    ...f.bat.map((b) => `${b.name}: ${b.runs} off ${b.balls} balls, ${b.fours} fours, ${b.sixes} sixes, ${b.out ?? 'not out'}`),
    ...f.bowl.map((b) => `${b.name}: ${b.wickets} wickets for ${b.runs} runs in ${oversText(b.legalBalls)} overs`),
    `Biggest over: number ${f.big.over + 1}, ${f.big.runs} runs, bowled by ${f.big.bowler}`,
    `First 6 overs: ${f.powerplay.at(-1)!.scoreAfter.runs}/${f.powerplay.at(-1)!.scoreAfter.wickets}`,
    f.result ? `Result: ${f.result}` : '',
  ].filter(Boolean).join('\n');
}

export function plainSummary(i: InningsCard, m: MatchCard): Pick<InningsSummary, 'summary' | 'highlights'> {
  const f = keyFacts(i, m);
  const top = f.bat[0]!;
  const ball = f.bowl[0]!;
  const pp = f.powerplay.at(-1)!.scoreAfter;
  return {
    summary: `${team(i.battingTeam).name} finished on ${i.runs}/${i.wickets} in ${oversText(i.legalBalls)} overs.${f.result ? ` ${f.result}.` : ` ${team(i.bowlingTeam).name} need ${i.runs + 1} to win.`}`,
    highlights: [
      `${top.name} top-scored with ${top.runs}${top.out ? '' : ' not out'} off ${top.balls} balls.`,
      ball.wickets ? `${ball.name} was the pick of the bowlers with ${ball.wickets}/${ball.runs}.` : `${team(i.battingTeam).name} were ${pp.runs}/${pp.wickets} after the powerplay.`,
      `Over ${f.big.over + 1}, bowled by ${f.big.bowler}, went for ${f.big.runs}.`,
    ],
  };
}

const SYSTEM = `You summarise one innings of a T20 match for fans on their phones.
Use only the facts given. Every number and name you write must appear in them. Do not calculate new numbers.
Reply with JSON only: {"summary": "<two short sentences>", "highlights": ["<line>", "<line>", "<line>"]}. Exactly three highlights, each under 16 words. No emojis.`;

export async function summarise(db: Db, bus: Bus, llm: Llm, m: MatchCard) {
  try {
    const i = m.innings[m.innings.length - 1]!;
    const facts = factSheet(i, m);
    let out = plainSummary(i, m);
    let source: 'ai' | 'auto' = 'auto';
    const ai = llm.enabled ? await llm.json<{ summary?: unknown; highlights?: unknown }>({ system: SYSTEM, user: facts, temperature: 0.5, timeoutMs: 12_000 }) : null;
    if (typeof ai?.summary === 'string' && Array.isArray(ai.highlights) && ai.highlights.length === 3 && ai.highlights.every((h) => typeof h === 'string')) {
      const allowed = `${facts}\n${team(i.bowlingTeam).name}\n20 overs, 3, ${i.runs + 1}`;
      if (!ungrounded([ai.summary, ...ai.highlights].join(' '), allowed).length) {
        out = { summary: ai.summary, highlights: ai.highlights as string[] };
        source = 'ai';
      }
    }
    const s: InningsSummary = { round: m.round, innings: i.innings, ...out, source };
    await db.query(
      'INSERT INTO summaries (match_id, round, innings, summary, highlights, source) VALUES ($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT DO NOTHING',
      [MATCH_ID, s.round, s.innings, s.summary, JSON.stringify(s.highlights), s.source]);
    bus.broadcast({ type: 'summary', ...s });
  } catch (e) {
    console.error('innings summary failed:', (e as Error).message);
  }
}
