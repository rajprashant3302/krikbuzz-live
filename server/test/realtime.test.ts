import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Bus } from '../src/bus.ts';
import { Hub } from '../src/hub.ts';
import { boot, listen, until } from './helpers.ts';
import type { TestApp } from './helpers.ts';

let app: TestApp;
before(async () => { app = await boot(); });
after(() => app.close());

const consecutive = (seqs: number[]) => seqs.every((s, i) => i === 0 || s === seqs[i - 1]! + 1);

test('50 fans all get every ball, in order, within a second', async () => {
  const late: number[] = [];
  const fans = Array.from({ length: 50 }, () => listen(app, 'matchId=demo'));
  for (const f of fans) f.ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.type === 'ball') late.push(Date.now() - m.ts); });
  await Promise.all(fans.map((f) => f.open));
  await until(() => fans.every((f) => f.balls().length >= 15), '15 balls each');
  for (const f of fans) assert.ok(consecutive(f.balls().map((b) => b.seq)));
  assert.ok(Math.max(...late) < 1000, `slowest took ${Math.max(...late)} ms`);
  fans.forEach((f) => f.ws.close());
});

test('a fan who drops off gets what they missed, then live balls, with no gap or repeat', async () => {
  const first = listen(app, 'matchId=demo');
  await until(() => first.balls().length >= 3, 'some balls');
  first.ws.terminate();
  const lastSeen = first.balls().at(-1)!.seq;
  await new Promise((r) => setTimeout(r, 900));

  // Fifty at once, landing at different moments relative to the next ball.
  const back = await Promise.all(Array.from({ length: 50 }, async (_, i) => {
    await new Promise((r) => setTimeout(r, i * 7));
    return listen(app, `matchId=demo&since=${lastSeen}`);
  }));
  await until(() => back.every((f) => f.messages.some((m) => m.type === 'live') && f.balls().length >= 14), 'replay and live');
  for (const f of back) {
    const seqs = f.balls().map((b) => b.seq);
    assert.equal(seqs[0], lastSeen + 1);
    assert.ok(consecutive(seqs));
    const live = f.messages.findIndex((m) => m.type === 'live');
    assert.ok(f.messages.slice(0, live).filter((m) => m.type === 'ball').length >= 5, 'missed balls come before the live marker');
    f.ws.close();
  }
});

test('replay from zero falls back to the database when memory does not reach that far', async () => {
  const hub = app.hub as any;
  await until(() => hub.recent.length > 30, 'enough balls');
  for (const b of hub.recent.splice(0, 20)) hub.frames.delete(b.seq);
  const fan = listen(app, 'matchId=demo&since=0');
  await until(() => fan.balls().length > 35, 'replay');
  const seqs = fan.balls().map((b) => b.seq);
  assert.equal(seqs[0], 1);
  assert.ok(consecutive(seqs));
  fan.ws.close();
});

test('an event lost between instances is repaired from the database', async () => {
  const fan = listen(app, 'matchId=demo');
  await until(() => fan.balls().length >= 2, 'live');
  const hub = app.hub as any;
  const real = hub.onBall.bind(hub);
  let dropped = 0;
  hub.onBall = (b: any) => { if (dropped < 2) dropped++; else real(b); };
  await until(() => dropped === 2 && fan.balls().length >= 12, 'recovery');
  assert.ok(consecutive(fan.balls().map((b) => b.seq)));
  fan.ws.close();
});

test('unknown matches and bad since values are refused', async () => {
  await assert.rejects(listen(app, 'matchId=other').open as Promise<void>, /404/);
  await assert.rejects(listen(app, 'matchId=demo&since=-4').open as Promise<void>, /400/);
});

test('an instance that starts while another is bowling loads each ball once', async () => {
  await until(() => app.hub.latestSeq > 20, 'some history');
  const bus = new Bus(null);
  // The other instance's next ball arrives while this one is still reading its history.
  const slow = { ...app.db, query: async (sql: string, params?: unknown[]) => {
    const rows = await app.db.query(sql, params);
    if (sql.includes('FROM balls') && sql.includes('seq > $2')) {
      bus.broadcast((app.hub as any).recent.at(-1));
      await new Promise((r) => setTimeout(r, 60));
    }
    return rows;
  } };
  const hub = new Hub(slow as typeof app.db, bus);
  try {
    await hub.start(createServer());
    await new Promise((r) => setTimeout(r, 300));
    const seqs = hub.fromMemory(0)!.map((b) => b.seq);
    assert.ok(seqs.length > 20 && consecutive(seqs), `got ${seqs.slice(0, 40)}`);
    assert.equal(hub.fromMemory(15)![0]!.seq, 16);
  } finally {
    hub.close();
  }
});
