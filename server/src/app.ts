import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import compression from 'compression';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { BUCKETS, OVERS_PER_INNINGS } from '../../shared/types.ts';
import type { Bucket, ChatMessage } from '../../shared/types.ts';
import { chase, currentInnings } from '../../shared/scorecard.ts';
import { team } from '../../shared/teams.ts';
import { ask } from './ask.ts';
import { Auth, requireAdmin, requireUser } from './auth.ts';
import { Bus } from './bus.ts';
import { Commentator } from './commentary.ts';
import { MATCH_ID, config } from './config.ts';
import { openDb } from './db.ts';
import { Engine } from './engine.ts';
import { HttpError } from './http.ts';
import { Hub } from './hub.ts';
import { Llm } from './llm.ts';
import { abusive, moderate } from './moderation.ts';
import { leaderboard, mine, nextOver, place, position, standing } from './predictions.ts';
import { Push } from './push.ts';
import { RateLimiter } from './ratelimit.ts';
import { FORCED } from './simulator.ts';
import type { Forced } from './simulator.ts';
import { ballsSince } from './store.ts';
import { summarise } from './summary.ts';

const matchOnly = (req: Request, _res: Response, next: NextFunction) => {
  if (req.params.id !== MATCH_ID) throw new HttpError(404, 'no_match', 'There is no match with that id.');
  next();
};

export async function startApp(port = config.port) {
  const db = await openDb(config.databaseUrl, config.dataDir);
  const bus = new Bus(config.redisUrl);
  const llm = new Llm();
  const [auth, push] = await Promise.all([Auth.create(db, config), Push.create(db)]);
  const hub = new Hub(db, bus);
  const engine = new Engine(db, bus, hub);
  const commentator = new Commentator(db, bus, hub, llm);
  const limiter = new RateLimiter(bus);

  engine.onLead = (card) => commentator.catchUp(card.innings.flatMap((i) => i.overs.flatMap((o) => o.balls)));
  engine.onBall = (ball, card) => {
    commentator.add(ball);
    if (ball.wicket) push.wicket(ball).catch((e) => console.error('push:', e.message));
    if (ball.inningsEnd) void summarise(db, bus, llm, card);
  };

  const limit = async (key: string, max: number, windowMs: number, message: string) => {
    const wait = await limiter.take(key, max, windowMs);
    if (wait) throw new HttpError(429, 'slow_down', message, wait);
  };

  const app = express();
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
    });
    next();
  });
  app.use(compression());

  const api = express.Router();
  api.use(express.json({ limit: '10kb' }));
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  api.get('/health', (_req, res) => { res.json({ status: 'ok' }); });
  api.get('/status', (_req, res) => {
    res.json({ now: Date.now(), instance: bus.id, bowling: engine.leading, storeMs: engine.storeMs, redis: bus.redis !== null, latestSeq: hub.latestSeq, viewers: hub.viewers, ai: llm.status });
  });

  api.use(auth.identify);

  api.post('/auth/signup', async (req, res) => {
    await limit(`signup:${req.ip}`, 120, 60_000, 'Too many sign-ups from this network. Try again in a minute.');
    res.status(201).json(await auth.signup(req.body));
  });
  api.post('/auth/login', async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    await limit(`login:${req.ip}:${email}`, 20, 300_000, 'Too many attempts. Try again in a few minutes.');
    res.json(await auth.login(req.body));
  });
  api.get('/auth/me', requireUser, (req, res) => { res.json({ user: req.user }); });

  const describe = async () => {
    const card = hub.card;
    const p = await position(db);
    const [m] = await db.query('SELECT title FROM matches WHERE id = $1', [MATCH_ID]);
    const inn = currentInnings(card);
    return {
      id: MATCH_ID, title: m!.title, status: 'live', round: card.round, latestSeq: hub.latestSeq,
      teams: [card.innings[0]!.battingTeam, card.innings[0]!.bowlingTeam].map((c) => ({ code: c, name: team(c).name })),
      innings: card.innings.map((i) => ({
        innings: i.innings, battingTeam: i.battingTeam, runs: i.runs, wickets: i.wickets, legalBalls: i.legalBalls,
        overs: `${Math.floor(i.legalBalls / 6)}.${i.legalBalls % 6}`,
      })),
      current: { innings: inn.innings, over: card.lastBall?.over ?? 0, ball: card.lastBall?.ball ?? 0 },
      chase: chase(card), target: card.target, result: card.result?.text ?? null, viewers: hub.viewers,
      nextOver: nextOver(p),
    };
  };
  api.get('/matches', async (_req, res) => { res.json({ matches: [await describe()] }); });

  const match = express.Router({ mergeParams: true });
  match.use(matchOnly);

  match.get('/', async (_req, res) => { res.json({ match: await describe() }); });

  match.get('/balls', async (req, res) => {
    // Without `since` you get the match in progress; since=0 is everything that is stored.
    const raw = req.query.since;
    const since = raw === undefined ? hub.card.innings[0]!.overs[0]!?.balls[0]!.seq - 1 || 0 : Number(raw);
    if (!Number.isInteger(since) || since < 0) throw new HttpError(400, 'bad_since', '"since" must be a whole number.');
    res.json({ balls: hub.fromMemory(since) ?? (await ballsSince(db, MATCH_ID, since)) });
  });

  match.get('/history', async (_req, res) => {
    const [summaries, results] = await Promise.all([
      db.query('SELECT round, innings, summary, highlights, source FROM summaries WHERE match_id = $1 AND round >= $2 ORDER BY round DESC, innings DESC', [MATCH_ID, hub.card.round - 1]),
      db.query('SELECT round, data, finished_at AS "finishedAt" FROM results WHERE match_id = $1 ORDER BY round DESC LIMIT 5', [MATCH_ID]),
    ]);
    res.json({ summaries, results: results.map((r) => ({ round: r.round, finishedAt: r.finishedAt, ...r.data })) });
  });

  match.post('/predictions', requireUser, async (req, res) => {
    const { innings, over, bucket } = req.body ?? {};
    if (innings !== 1 && innings !== 2) throw new HttpError(400, 'bad_innings', '"innings" must be 1 or 2.');
    if (!Number.isInteger(over) || over < 0 || over >= OVERS_PER_INNINGS) throw new HttpError(400, 'bad_over', `"over" must be 0 to ${OVERS_PER_INNINGS - 1}, as in a ball's "over" field.`);
    if (!BUCKETS.includes(bucket)) throw new HttpError(400, 'bad_bucket', '"bucket" must be 0-5, 6-10 or 11+.');
    res.status(201).json({ prediction: await place(db, req.user!.id, innings, over, bucket as Bucket) });
  });
  match.get('/predictions', requireUser, async (req, res) => {
    const p = await position(db);
    res.json({ predictions: await mine(db, req.user!.id, p.round), nextOver: nextOver(p) });
  });

  match.get('/leaderboard', async (req, res) => {
    const round = req.query.scope === 'match' ? hub.card.round : null;
    const [entries, me] = await Promise.all([leaderboard(db, round), req.user ? standing(db, round, req.user.id) : null]);
    res.json({ scope: round === null ? 'overall' : 'match', leaderboard: entries, me });
  });

  match.get('/chat', async (_req, res) => {
    const rows = await db.query(
      `SELECT c.id, c.text, c.created_at AS "createdAt", u.id AS "userId", u.name FROM chat_messages c
       JOIN users u ON u.id = c.user_id WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT 60`, [MATCH_ID]);
    res.json({ messages: rows.reverse().map((r) => ({ id: r.id, text: r.text, createdAt: r.createdAt, user: { id: r.userId, name: r.name } })) });
  });
  match.post('/chat', requireUser, async (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.replace(/\s+/g, ' ').trim() : '';
    if (!text || text.length > 280) throw new HttpError(400, 'bad_text', 'Write a message of up to 280 characters.');
    const blocked = () => new HttpError(422, 'blocked', 'That message was blocked for abuse. Keep it about the cricket.');
    const wait = await limiter.take(`chat:${req.user!.id}`, 5, 10_000);
    if (abusive(text)) throw blocked();
    if (wait) throw new HttpError(429, 'slow_down', 'You can send 5 messages every 10 seconds.', wait);
    if (await moderate(text, llm)) throw blocked();
    const [row] = await db.query(
      'INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1, $2, $3) RETURNING id, created_at', [MATCH_ID, req.user!.id, text]);
    const message: ChatMessage = {
      id: row!.id, text, createdAt: new Date(row!.created_at).toISOString(), user: { id: req.user!.id, name: req.user!.name },
    };
    bus.broadcast({ type: 'chat', message });
    res.status(201).json({ message });
  });

  match.post('/ask', async (req, res) => {
    await limit(`ask:${req.user?.id ?? req.ip}`, 20, 60_000, 'That is a lot of questions. Give it a minute.');
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question || question.length > 300) throw new HttpError(400, 'bad_question', 'Ask a question of up to 300 characters.');
    res.json(await ask(question, hub.card, llm));
  });

  match.post('/simulate', requireAdmin, (req, res) => {
    const outcome = req.body?.outcome ?? null;
    if (outcome !== null && !FORCED.includes(outcome)) throw new HttpError(400, 'bad_outcome', `"outcome" must be one of ${FORCED.join(', ')}.`);
    bus.emit({ kind: 'simulate', outcome: outcome as Forced | null });
    res.status(202).json({ accepted: true, outcome });
  });
  api.use('/matches/:id', match);

  api.get('/push/key', (_req, res) => { res.json({ publicKey: push.publicKey }); });
  api.post('/push/subscribe', requireUser, async (req, res) => {
    await push.subscribe(req.user!.id, req.body);
    res.status(201).json({ subscribed: true });
  });
  api.post('/push/unsubscribe', requireUser, async (req, res) => {
    await push.unsubscribe(req.user!.id, req.body?.endpoint);
    res.json({ subscribed: false });
  });

  api.use(() => { throw new HttpError(404, 'not_found', 'There is nothing at this address.'); });
  app.use('/api', api);

  const web = resolve(import.meta.dirname, '../../dist');
  if (existsSync(web)) {
    app.use('/assets', express.static(`${web}/assets`, { immutable: true, maxAge: '1y' }));
    app.use(express.static(web, { cacheControl: false, setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
    app.get('/{*path}', (_req, res) => { res.set('Cache-Control', 'no-cache').sendFile(`${web}/index.html`); });
  }

  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      if (err.retryAfter) res.set('Retry-After', String(err.retryAfter));
      return void res.status(err.status).json({ error: { code: err.code, message: err.message, retryAfter: err.retryAfter } });
    }
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
      return void res.status(err.status).json({ error: { code: 'bad_body', message: 'The request body could not be read.' } });
    }
    console.error(err);
    res.status(500).json({ error: { code: 'server_error', message: 'Something went wrong on our side. Try again.' } });
  });

  const server = createServer(app);
  await hub.start(server);
  engine.start();
  await new Promise<void>((ok, fail) => server.once('error', fail).listen(port, ok));

  let closing: Promise<void> | null = null;
  const close = () => (closing ??= (async () => {
    await engine.stop();
    commentator.stop();
    hub.close();
    server.close();
    server.closeAllConnections();
    bus.close();
    await db.close();
  })());
  const address = server.address();
  return { port: typeof address === 'object' && address ? address.port : port, close, db, hub };
}
