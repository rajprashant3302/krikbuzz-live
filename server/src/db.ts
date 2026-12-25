import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

type Row = Record<string, any>;
export interface Queryable {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per match. It is also the lock: storing a ball updates it, placing a prediction share-locks it.
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  last_seq INT NOT NULL DEFAULT 0,
  round INT NOT NULL DEFAULT 1,
  innings INT NOT NULL DEFAULT 1,
  current_over INT NOT NULL DEFAULT -1,
  innings_closed BOOLEAN NOT NULL DEFAULT false,
  leader TEXT,
  lease_until TIMESTAMPTZ NOT NULL DEFAULT 'epoch'
);

CREATE TABLE IF NOT EXISTS balls (
  match_id TEXT NOT NULL REFERENCES matches(id),
  seq INT NOT NULL,
  round INT NOT NULL,
  innings INT NOT NULL,
  over_no INT NOT NULL,
  runs INT NOT NULL,
  payload JSONB NOT NULL,
  commentary TEXT,
  commentary_source TEXT,
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS balls_round ON balls (match_id, round, seq);

CREATE TABLE IF NOT EXISTS predictions (
  match_id TEXT NOT NULL REFERENCES matches(id),
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  round INT NOT NULL,
  innings INT NOT NULL,
  over_no INT NOT NULL,
  bucket SMALLINT NOT NULL CHECK (bucket BETWEEN 0 AND 2),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'scored', 'void')),
  points INT,
  over_runs INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, round, innings, over_no, user_id)
);
CREATE INDEX IF NOT EXISTS predictions_user ON predictions (match_id, user_id, round);

CREATE TABLE IF NOT EXISTS chat_messages (
  id SERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id),
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_recent ON chat_messages (match_id, id DESC);

CREATE TABLE IF NOT EXISTS summaries (
  match_id TEXT NOT NULL REFERENCES matches(id),
  round INT NOT NULL,
  innings INT NOT NULL,
  summary TEXT NOT NULL,
  highlights JSONB NOT NULL,
  source TEXT NOT NULL,
  PRIMARY KEY (match_id, round, innings)
);

CREATE TABLE IF NOT EXISTS results (
  match_id TEXT NOT NULL REFERENCES matches(id),
  round INT NOT NULL,
  data JSONB NOT NULL,
  finished_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, round)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  keys JSONB NOT NULL
);

INSERT INTO matches (id, title) VALUES ('demo', 'Krikbuzz T20 Cup') ON CONFLICT DO NOTHING;
`;

/** Postgres when there is a URL, otherwise the same Postgres compiled to WebAssembly. Same SQL for both. */
export async function openDb(url: string | null, dataDir: string): Promise<Db> {
  return url ? openPostgres(url) : openEmbedded(dataDir);
}

async function openPostgres(url: string): Promise<Db> {
  const pool = new pg.Pool({ connectionString: url, max: 12, connectionTimeoutMillis: 8000 });
  pool.on('error', (e) => console.error('idle database connection failed:', e.message));
  const on = (c: pg.Pool | pg.PoolClient): Queryable => ({
    query: async (sql, params) => (await c.query(sql, params as any[])).rows as any,
  });
  const db: Db = {
    ...on(pool),
    async tx(fn) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query('BEGIN');
        const out = await fn(on(client));
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch((err) => { broken = err; });
        throw e;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
  // Two instances may boot together; the advisory lock makes them take turns creating tables.
  await db.tx(async (q) => {
    await q.query('SELECT pg_advisory_xact_lock(726354)');
    await q.query(SCHEMA);
  });
  return db;
}

async function openEmbedded(dataDir: string): Promise<Db> {
  if (dataDir !== 'memory') mkdirSync(dataDir, { recursive: true });
  const lite = await PGlite.create(dataDir === 'memory' ? undefined : `${dataDir}/pg`);
  await lite.exec(SCHEMA);
  return {
    query: async (sql, params) => (await lite.query(sql, params as any[])).rows as any,
    tx: (fn) => lite.transaction((t) => fn({
      query: async (sql, params) => (await t.query(sql, params as any[])).rows as any,
    })),
    close: () => lite.close(),
  };
}

/** Reads a server-wide value, creating it once. Every instance ends up with the same one. */
export async function setting(db: Queryable, key: string, create: () => string): Promise<string> {
  await db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT DO NOTHING', [key, create()]);
  return (await db.query('SELECT value FROM settings WHERE key = $1', [key]))[0]!.value;
}
