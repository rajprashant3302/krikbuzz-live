import type { Ball } from '../../shared/types.ts';
import { surname, team } from '../../shared/teams.ts';
import type { Bus } from './bus.ts';
import { MATCH_ID, config } from './config.ts';
import type { Db } from './db.ts';
import { ungrounded } from './grounding.ts';
import type { Hub } from './hub.ts';
import type { Llm } from './llm.ts';

/** Everything the commentator is allowed to know about a ball. */
export function factsOf(b: Ball): string {
  const parts = [
    `${b.bowler.name} to ${b.striker.name}`,
    `${b.delivery.kph} kph, ${b.delivery.length}, ${b.delivery.line}`,
  ];
  if (b.isFreeHit) parts.push('free hit');
  if (b.wicket) {
    parts.push(`WICKET: ${b.wicket.playerOut.name} ${b.wicket.kind}${b.wicket.fielder ? ` (${b.wicket.fielder.name})` : ''}`);
    if (b.shot) parts.push(`played a ${b.shot.name} towards ${b.shot.zone}`);
  } else if (b.extraType) {
    parts.push(`${b.extraType}, ${b.extras} extra${b.batRuns ? `, plus ${b.batRuns} off the bat` : ''}`);
  } else {
    parts.push(b.batRuns === 0 ? 'no run' : b.batRuns === 4 ? 'FOUR' : b.batRuns === 6 ? 'SIX' : `${b.batRuns} run${b.batRuns > 1 ? 's' : ''}`);
    parts.push(b.shot ? `${b.shot.name} towards ${b.shot.zone}` : 'beaten or left alone');
  }
  parts.push(`${b.battingTeam} now ${b.score.runs}/${b.score.wickets}`);
  if (b.result) parts.push(b.result.text);
  return parts.join('; ');
}

const variant = (b: Ball, lines: string[]) => lines[(b.seq * 7 + b.delivery.kph) % lines.length]!;

/** Plain commentary written from the ball alone. Used without an AI key and whenever the AI fails. */
export function plainLine(b: Ball): string {
  const bat = surname(b.striker.name);
  const bowl = surname(b.bowler.name);
  const { length, line, kph } = b.delivery;
  const s = b.shot;
  const end = b.result ? ` ${b.result.text}!` : '';
  if (b.wicket) {
    const f = b.wicket.fielder ? surname(b.wicket.fielder.name) : '';
    const lines = {
      bowled: () => variant(b, [`Through the gate! ${bowl} hits the stumps, ${length} ${line}.`, `Bowled him! ${bat} misses, ${bowl} doesn't.`]),
      lbw: () => variant(b, [`Trapped in front. ${length} ${line}, and up goes the finger.`, `${bowl} pins ${bat} on the pad and that is plumb.`]),
      caught: () => s?.name === 'edge' ? `Thin edge, and ${f} takes it behind the stumps. ${bat} walks.`
        : f === bowl ? `Caught and bowled! ${bat} chips it straight back to ${f}.`
        : variant(b, [`In the air… and taken! ${f} holds on at ${s!.zone}.`, `${bat} goes for the ${s!.name} and picks out ${f}.`]),
      'run out': () => `Yes, no, too late! ${f} finds ${bat} short of the crease.`,
      stumped: () => `Past the bat, and ${f} whips the bails off. ${bat} is stranded.`,
    };
    return lines[b.wicket.kind]() + end;
  }
  if (b.extraType === 'wide') return variant(b, [`${b.delivery.line === 'wide of off' ? 'Too far outside off' : 'Slides down leg'}, and the umpire stretches out both arms.`, `${bowl} loses the line. Wide.`]) + end;
  if (b.extraType === 'no-ball') return `${bowl} oversteps. No-ball${b.batRuns ? `, and ${bat} takes ${b.batRuns} off it` : ''}.${end || ' Free hit to come.'}`;
  if (b.extraType) return `Off the ${b.extraType === 'bye' ? 'keeper' : 'pad'} and they get ${b.extras} ${b.extraType}${b.extras > 1 ? 's' : ''}.${end}`;
  switch (b.batRuns) {
    case 6: return variant(b, [`Gone! ${bat} clears the rope with a ${s!.name}.`, `${length[0]!.toUpperCase()}${length.slice(1)}, and ${bat} sends it into the crowd at ${s!.zone}.`, `Big, bigger, six. ${s!.name} from ${bat}.`]) + end;
    case 4: return variant(b, [`Cracked away! ${s!.name} from ${bat}, four to ${s!.zone}.`, `Nobody is stopping that. ${bat} finds the rope at ${s!.zone}.`, `${bowl} bowls it ${line} and ${bat} puts it away for four.`]) + end;
    case 0: return s
      ? variant(b, [`${length} ${line}, ${bat} can't beat ${s.zone}.`, `Solid ${s.name} from ${bat}, straight to the fielder.`, `${kph} kph from ${bowl}, met with a ${s.name}. No run.`])
      : variant(b, [`Beaten! ${bowl} gets one past ${bat}.`, `${bat} lets that one go ${line}.`, `Swing and a miss from ${bat}.`]);
    default: return variant(b, [
      `${bat} works it to ${s!.zone} for ${b.batRuns}.`,
      `${s!.name} towards ${s!.zone}, they run ${b.batRuns}.`,
      `${length} ${line}, and the ${s!.name} brings ${b.batRuns} to ${s!.zone}.`,
    ]) + end;
  }
}
const sentence = (s: string) => s.replace(/(^|[.!?] )([a-z])/g, (_, gap, letter) => gap + letter.toUpperCase());

const SYSTEM = `You are a lively Indian cricket commentator writing for fans on their phones.
For each numbered ball write ONE line, at most 18 words, in plain English with an occasional Hinglish touch.
Use only what that ball's facts say. Never add a number, milestone, record, injury, weather or player that is not in them.
No emojis, no hashtags. Vary how lines begin.
Reply with JSON only: {"lines": {"<ball number>": "<line>"}}`;

export function acceptLine(line: unknown, b: Ball): string | null {
  if (typeof line !== 'string') return null;
  const text = line.replace(/\s+/g, ' ').trim();
  if (text.length < 8 || text.length > 180 || /[<>{}]/.test(text)) return null;
  return ungrounded(text, factsOf(b)).length ? null : text;
}

/** Balls are sent to fans first and queued here afterwards, so a slow model only delays its own line. */
export class Commentator {
  private queue: Ball[] = [];
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private db: Db;
  private bus: Bus;
  private hub: Hub;
  private llm: Llm;
  constructor(db: Db, bus: Bus, hub: Hub, llm: Llm) {
    this.db = db;
    this.bus = bus;
    this.hub = hub;
    this.llm = llm;
  }

  add(ball: Ball) {
    if (!this.llm.enabled || this.hub.viewers === 0) return void this.publish([[ball, plainLine(ball), 'auto']]);
    this.queue.push(ball);
    if (!this.timer && !this.running) this.timer = setTimeout(() => void this.flush(), config.commentaryEveryMs);
  }

  private async flush() {
    this.timer = null;
    this.running = true;
    const batch = this.queue.splice(0, 8);
    const reply = await this.llm.json<{ lines?: Record<string, unknown> }>({
      system: SYSTEM, temperature: 0.8, maxTokens: 1200, timeoutMs: 9000,
      user: batch.map((b, i) => `${i + 1}. ${factsOf(b)}`).join('\n'),
    });
    await this.publish(batch.map((b, i) => {
      const line = acceptLine(reply?.lines?.[i + 1], b);
      return line ? [b, line, 'ai'] : [b, plainLine(b), 'auto'];
    }));
    this.running = false;
    if (this.queue.length && !this.timer) this.timer = setTimeout(() => void this.flush(), this.queue.length > 6 ? 0 : config.commentaryEveryMs / 2);
  }

  private async publish(lines: [Ball, string, 'ai' | 'auto'][]) {
    try {
      for (const [b, raw, source] of lines) {
        const text = sentence(raw);
        await this.db.query('UPDATE balls SET commentary = $3, commentary_source = $4 WHERE match_id = $1 AND seq = $2',
          [MATCH_ID, b.seq, text, source]);
        this.bus.broadcast({ type: 'commentary', seq: b.seq, text, source });
      }
    } catch (e) {
      console.error('commentary not saved:', (e as Error).message);
    }
  }

  /** Lines that were in the queue when an earlier instance stopped would otherwise stay blank. */
  catchUp(balls: Ball[]) {
    void this.publish(balls.filter((b) => !b.commentary).map((b) => [b, plainLine(b), 'auto']));
  }
  stop() { if (this.timer) clearTimeout(this.timer); }
}
