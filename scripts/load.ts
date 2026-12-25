/**
 * Connects many fans to a running server and checks what the brief promises: every ball, in order,
 * within a second, and a full replay after a drop.
 *
 *   npm run load -- https://your-app.example 50 40
 */
import { WebSocket } from 'ws';
import type { ServerMessage } from '../shared/types.ts';

const [target = 'http://localhost:4000', fansArg = '50', secondsArg = '40'] = process.argv.slice(2);
const base = target.replace(/\/$/, '');
const fans = Number(fansArg);
const seconds = Number(secondsArg);
const wsUrl = `${base.replace(/^http/, 'ws')}/ws?matchId=demo`;
/** Never jumps, unlike Date.now() when the system corrects its clock. */
const clock = () => performance.timeOrigin + performance.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The server stamps balls with its own clock, so measure how far that is from ours (Cristian's method). */
async function clockOffset(tries: number): Promise<number> {
  const samples: { rtt: number; offset: number }[] = [];
  for (let i = 0; i < tries; i++) {
    const sent = clock();
    const { now } = (await (await fetch(`${base}/api/status`)).json()) as { now: number };
    const rtt = clock() - sent;
    samples.push({ rtt, offset: now + rtt / 2 - clock() });
  }
  return samples.sort((a, b) => a.rtt - b.rtt)[0]!.offset;
}

interface Fan { ws: WebSocket; seqs: number[]; lags: number[]; live: boolean }
let offset = 0;
function join(since?: number): Fan {
  const fan: Fan = { ws: new WebSocket(since === undefined ? wsUrl : `${wsUrl}&since=${since}`), seqs: [], lags: [], live: false };
  fan.ws.on('message', (raw) => {
    const at = clock() + offset;
    const m = JSON.parse(String(raw)) as ServerMessage;
    if (m.type === 'live') fan.live = true;
    if (m.type !== 'ball') return;
    fan.seqs.push(m.seq);
    if (fan.live) fan.lags.push(at - m.ts);
  });
  fan.ws.on('error', (e) => console.error('socket:', e.message));
  return fan;
}
const broken = (seqs: number[]) => seqs.some((s, i) => i > 0 && s !== seqs[i - 1]! + 1);

offset = await clockOffset(8);
// Some machines (WSL among them) keep time badly enough to invent a second of delay within half a minute.
const resync = setInterval(() => void clockOffset(1).then((o) => { offset = o; }).catch(() => {}), 500);
const crowd = Array.from({ length: fans }, () => join());
while (crowd.some((f) => !f.live)) await sleep(50);
console.log(`${fans} fans connected to ${base}, watching for ${seconds}s`);

// A fifth of the crowd loses its network a third of the way in, and is away for a few balls.
await sleep((seconds * 1000) / 3);
const droppers = crowd.splice(0, Math.ceil(fans / 5));
droppers.forEach((f) => f.ws.terminate());
await sleep(Math.min(9000, (seconds * 1000) / 4));
const returned = droppers.map((f) => { const last = f.seqs.at(-1)!; return { last, fan: join(last) }; });
await sleep((seconds * 1000) / 3);

const all = [...crowd, ...returned.map((r) => r.fan)];
const lags = all.flatMap((f) => f.lags).sort((a, b) => a - b);
const at = (p: number) => Math.round(lags[Math.min(lags.length - 1, Math.floor(lags.length * p))]!);
const lastSeqs = crowd.map((f) => f.seqs.at(-1)!);
const badReplay = returned.filter((r) => r.fan.seqs[0] !== r.last + 1 || broken(r.fan.seqs)).length;
const gaps = crowd.filter((f) => broken(f.seqs)).length;

console.log(`balls delivered live   ${lags.length}`);
console.log(`delay p50 / p95 / max  ${at(0.5)} / ${at(0.95)} / ${at(1)} ms`);
console.log(`fans with a gap        ${gaps}`);
console.log(`bad replays            ${badReplay} of ${returned.length}`);
console.log(`spread at the end      ${Math.max(...lastSeqs) - Math.min(...lastSeqs)} ball(s)`);
clearInterval(resync);
all.forEach((f) => f.ws.close());
const ok = lags.length > 0 && gaps === 0 && badReplay === 0 && at(1) < 1000;
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
