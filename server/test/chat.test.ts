import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { abusive } from '../src/moderation.ts';
import { boot, listen, until } from './helpers.ts';
import type { TestApp } from './helpers.ts';

let app: TestApp;
before(async () => { app = await boot(); });
after(() => app.close());
const path = '/api/matches/demo/chat';

test('the word list sees through disguises and leaves cricket talk alone', () => {
  for (const s of ['you are a chutiya', 'ch00tiya umpire', 'f.u.c.k this', 'fuuuuuck', 'F U C K', 'teri MC', 'behench0d', 'sh1t', 'kys']) {
    assert.ok(abusive(s), s);
  }
  for (const s of ['What a shot!!', 'Shandar cover drive', 'classic Hyderabad assassin', 'he killed that ball', '100 off 55, 4 4 6 6', 'pass the ball', 'Scunthorpe', 'cocktail party at the ground', 'class bowling', 'Dickson at slip']) {
    assert.equal(abusive(s), false, s);
  }
});

test('messages reach every fan and are kept', async () => {
  const [a, b] = [listen(app, 'matchId=demo'), listen(app, 'matchId=demo')];
  await until(() => [a, b].every((f) => f.messages.some((m) => m.type === 'live')), 'live');
  const { token } = await app.signup('Meera');
  const r = await app.call('POST', path, { text: '  What a   shot! ' }, token);
  assert.equal(r.status, 201);
  assert.equal(r.body.message.text, 'What a shot!');
  for (const f of [a, b]) {
    const m: any = await until(() => f.messages.find((x) => x.type === 'chat'), 'chat');
    assert.equal(m.message.user.name, 'Meera');
    f.ws.close();
  }
  assert.equal((await app.call('GET', path)).body.messages.at(-1).text, 'What a shot!');
});

test('login, length, abuse and rate limits', async () => {
  assert.equal((await app.call('POST', path, { text: 'hi' })).status, 401);
  const { token } = await app.signup();
  assert.equal((await app.call('POST', path, { text: '   ' }, token)).status, 400);
  assert.equal((await app.call('POST', path, { text: 'x'.repeat(281) }, token)).status, 400);
  assert.equal((await app.call('POST', path, { text: 'umpire is a madarchod' }, token)).status, 422);

  const other = await app.signup();
  const sent = await Promise.all(Array.from({ length: 8 }, (_, i) => app.call('POST', path, { text: `ball ${i}` }, other.token)));
  assert.equal(sent.filter((r) => r.status === 201).length, 5);
  const refused = sent.find((r) => r.status === 429)!;
  assert.ok(Number(refused.headers.get('retry-after')) >= 1);
  // Abuse is still called abuse when the sender is over the limit.
  assert.equal((await app.call('POST', path, { text: 'chutiya' }, other.token)).status, 422);
});
