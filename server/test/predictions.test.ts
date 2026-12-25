import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { bucketFor } from '../../shared/scorecard.ts';
import { BUCKETS } from '../../shared/types.ts';
import type { Ball } from '../../shared/types.ts';
import { isOpen, nextOver, pointsFor } from '../src/predictions.ts';
import { boot, listen, until } from './helpers.ts';
import type { TestApp } from './helpers.ts';

let app: TestApp;
before(async () => { app = await boot({ ballEveryMs: 100 }); });
after(() => app.close());

test('buckets and points', () => {
  assert.deepEqual([0, 5, 6, 10, 11, 36].map(bucketFor), ['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
  assert.deepEqual([pointsFor('6-10', '6-10'), pointsFor('0-5', '6-10'), pointsFor('6-10', '11+'), pointsFor('0-5', '11+')], [10, 3, 3, 0]);
});

test('which overs are open', () => {
  const at = { round: 1, innings: 1, current_over: 4, innings_closed: false, last_seq: 30 };
  assert.equal(isOpen(at, 1, 4), false);
  assert.equal(isOpen(at, 1, 5), true);
  assert.equal(isOpen(at, 2, 0), true);
  assert.equal(isOpen({ ...at, innings_closed: true }, 1, 5), false);
  assert.equal(isOpen({ ...at, innings: 2 }, 1, 19), false);
  assert.deepEqual(nextOver({ ...at, current_over: 19 }), { round: 1, innings: 2, over: 0 });
  assert.equal(nextOver({ ...at, innings: 2, current_over: 19 }), null);
});

test('one call per fan per over, locked once it starts, scored when it ends', async () => {
  const feed = listen(app, 'matchId=demo&since=0');
  await until(() => feed.balls().length, 'first ball');
  const fans = await Promise.all(BUCKETS.map((b) => app.signup(b)));
  const { nextOver: target } = (await app.call('GET', '/api/matches/demo')).body.match;
  // Two overs ahead, so that a slow machine cannot start the over while the test is still talking.
  const over = target.over + 2;
  const path = '/api/matches/demo/predictions';

  const placed = await Promise.all(fans.map((f, i) => app.call('POST', path, { innings: 1, over, bucket: BUCKETS[i] }, f.token)));
  placed.forEach((r) => assert.equal(r.status, 201));

  const twice = await Promise.all(Array.from({ length: 5 }, () => app.call('POST', path, { innings: 1, over, bucket: '11+' }, fans[0]!.token)));
  twice.forEach((r) => assert.equal(r.body.error.code, 'already_predicted'));

  assert.equal((await app.call('POST', path, { innings: 1, over, bucket: '0-5' })).status, 401);
  assert.equal((await app.call('POST', path, { innings: 1, over, bucket: '7' }, fans[0]!.token)).status, 400);
  const late = await app.call('POST', path, { innings: 1, over: 0, bucket: '0-5' }, fans[0]!.token);
  assert.deepEqual([late.status, late.body.error.code], [409, 'over_locked']);

  const done = await until(() => feed.messages.find((m) => m.type === 'over' && m.over === over && m.innings === 1), 'the over to finish');
  const recount = feed.balls().filter((b: Ball) => b.innings === 1 && b.over === over).reduce((n, b) => n + b.runs, 0);
  assert.equal((done as any).runs, recount);

  for (const [i, f] of fans.entries()) {
    const { predictions } = (await app.call('GET', path, undefined, f.token)).body;
    assert.equal(predictions[0].points, pointsFor(BUCKETS[i]!, bucketFor(recount)));
    assert.equal(predictions[0].overRuns, recount);
  }
  const { leaderboard } = (await app.call('GET', '/api/matches/demo/leaderboard')).body;
  assert.equal(leaderboard[0].points, 10);
  assert.equal(leaderboard[0].name, bucketFor(recount));
  await until(() => feed.messages.some((m) => m.type === 'leaderboard'), 'the live leaderboard');
  feed.ws.close();
});

test('racing the first ball of an over never lets a late call in', async () => {
  const feed = listen(app, 'matchId=demo');
  await until(() => feed.balls().length, 'live');
  const fans = await Promise.all(Array.from({ length: 12 }, () => app.signup()));
  const { nextOver: t } = (await app.call('GET', '/api/matches/demo')).body.match;
  const accepted: number[] = [];
  const over = t.over;
  await Promise.all(fans.map(async (f, i) => {
    await new Promise((r) => setTimeout(r, i * 70));
    const r = await app.call('POST', '/api/matches/demo/predictions', { innings: t.innings, over, bucket: '6-10' }, f.token);
    if (r.status === 201) accepted.push(f.user.id);
  }));
  const rows = await app.db.query(
    `SELECT p.user_id FROM predictions p WHERE p.innings = $1 AND p.over_no = $2 AND p.round = $3 AND p.user_id = ANY($4)`,
    [t.innings, over, t.round, fans.map((f) => f.user.id)]);
  assert.deepEqual(rows.map((r) => r.user_id).sort(), accepted.sort());
  const [first] = await app.db.query('SELECT (payload->>\'ts\')::float8 AS ts FROM balls WHERE innings = $1 AND over_no = $2 AND round = $3 ORDER BY seq LIMIT 1', [t.innings, over, t.round]);
  const [last] = await app.db.query(`SELECT max(extract(epoch FROM created_at) * 1000)::float8 AS ts FROM predictions WHERE over_no = $1 AND user_id = ANY($2)`, [over, fans.map((f) => f.user.id)]);
  if (first && last?.ts) assert.ok(last.ts <= first.ts + 60, 'no call was stored after the over began');
  feed.ws.close();
});
