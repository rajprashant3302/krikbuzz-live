const env = process.env;
const num = (key: string, fallback: number) => {
  const v = env[key];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${key} must be a number, got "${v}"`);
  return n;
};

export const MATCH_ID = 'demo';

export const config = {
  port: num('PORT', 4000),
  databaseUrl: env.DATABASE_URL || null,
  /** Where the embedded database lives when DATABASE_URL is not set. "memory" keeps nothing. */
  dataDir: env.DATA_DIR || './data',
  redisUrl: env.REDIS_URL || null,
  jwtSecret: env.JWT_SECRET || null,
  adminEmail: env.ADMIN_EMAIL?.trim().toLowerCase() || null,
  adminPassword: env.ADMIN_PASSWORD || null,
  /** An ordinary fan account for reviewers, so that they need not sign up. */
  testFanEmail: env.TEST_FAN_EMAIL?.trim().toLowerCase() || null,
  testFanPassword: env.TEST_FAN_PASSWORD || null,
  /** The brief allows 3 s between balls. The margin absorbs a slow write. */
  ballEveryMs: num('BALL_EVERY_MS', 2600),
  /** Full matches kept in the balls table. Results, predictions and chat are kept forever. */
  keepRounds: num('KEEP_ROUNDS', 6),
  /** Commentary requests are batched so that a free LLM tier lasts. */
  commentaryEveryMs: num('COMMENTARY_EVERY_MS', 7000),
  trustProxy: num('TRUST_PROXY', 1),
  vapidContact: env.VAPID_CONTACT || 'mailto:admin@example.com',
};
export type Config = typeof config;
