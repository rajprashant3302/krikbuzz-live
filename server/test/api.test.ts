import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from './helpers.ts';
import type { TestApp } from './helpers.ts';

let app: TestApp;
before(async () => { app = await boot(); });
after(() => app.close());

test('health', async () => {
  const r = await app.call('GET', '/api/health');
  assert.deepEqual([r.status, r.body], [200, { status: 'ok' }]);
});

test('sign up, log in, and be told when either is wrong', async () => {
  const creds = { email: 'Asha@Test.dev', password: 'secret-1', name: 'Asha' };
  const up = await app.call('POST', '/api/auth/signup', creds);
  assert.equal(up.status, 201);
  assert.ok(up.body.token);
  assert.equal(up.body.user.email, 'asha@test.dev');
  assert.equal('password_hash' in up.body.user, false);
  assert.equal((await app.call('POST', '/api/auth/signup', creds)).status, 409);
  assert.equal((await app.call('POST', '/api/auth/signup', { ...creds, email: 'nope' })).status, 400);
  assert.equal((await app.call('POST', '/api/auth/login', creds)).status, 200);
  assert.equal((await app.call('POST', '/api/auth/login', { ...creds, password: 'wrong' })).status, 401);
  assert.equal((await app.call('POST', '/api/auth/login', { email: 'nobody@test.dev', password: 'x' })).status, 401);
});

test('roles come from the server, not from the request', async () => {
  const r = await app.call('POST', '/api/auth/signup', { email: 'sly@test.dev', password: 'secret-1', name: 'Sly', role: 'admin' });
  assert.equal(r.body.user.role, 'fan');
  const sim = '/api/matches/demo/simulate';
  assert.equal((await app.call('POST', sim, {})).status, 401);
  assert.equal((await app.call('POST', sim, {}, 'forged.token.here')).status, 401);
  assert.equal((await app.call('POST', sim, {}, r.body.token)).status, 403);
  const admin = await app.call('POST', '/api/auth/login', { email: 'boss@test.dev', password: 'boss-password' });
  assert.equal(admin.body.user.role, 'admin');
  assert.equal((await app.call('POST', sim, { outcome: 'six' }, admin.body.token)).status, 202);
  assert.equal((await app.call('POST', sim, { outcome: 'century' }, admin.body.token)).status, 400);
});

test('the test fan can log in and is only a fan', async () => {
  const r = await app.call('POST', '/api/auth/login', { email: 'reviewer@test.dev', password: 'reviewer-1' });
  assert.deepEqual([r.status, r.body.user.role], [200, 'fan']);
  assert.equal((await app.call('POST', '/api/matches/demo/simulate', {}, r.body.token)).status, 403);
});

test('matches list and balls since a sequence number', async () => {
  const { body } = await app.call('GET', '/api/matches');
  assert.equal(body.matches[0].id, 'demo');
  await new Promise((r) => setTimeout(r, 800));
  const all = (await app.call('GET', '/api/matches/demo/balls?since=0')).body.balls;
  assert.ok(all.length >= 5);
  all.forEach((b: any, i: number) => assert.equal(b.seq, i + 1));
  const tail = (await app.call('GET', '/api/matches/demo/balls?since=3')).body.balls;
  assert.equal(tail[0].seq, 4);
  assert.deepEqual((await app.call('GET', '/api/matches/demo/balls?since=999999')).body.balls, []);
  assert.equal((await app.call('GET', '/api/matches/demo/balls?since=abc')).status, 400);
  assert.equal((await app.call('GET', '/api/matches/nope/balls')).status, 404);
});

test('bad bodies and unknown addresses get a clear error, not a crash', async () => {
  const res = await fetch(`${app.base}/api/auth/login`, { method: 'POST', body: '{oops', headers: { 'content-type': 'application/json' } });
  assert.equal(res.status, 400);
  assert.equal((await app.call('POST', '/api/auth/login', { email: { $ne: 1 }, password: ['x'] })).status, 401);
  assert.equal((await app.call('GET', '/api/nothing')).status, 404);
});

test('push only accepts real push services', async () => {
  const { token } = await app.signup();
  const keys = { p256dh: 'x', auth: 'y' };
  assert.equal((await app.call('POST', '/api/push/subscribe', { endpoint: 'https://169.254.169.254/x', keys }, token)).status, 400);
  assert.equal((await app.call('POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys }, token)).status, 201);
});
