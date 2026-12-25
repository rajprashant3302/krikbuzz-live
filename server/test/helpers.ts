import { WebSocket } from 'ws';
import { startApp } from '../src/app.ts';
import { config } from '../src/config.ts';
import type { Config } from '../src/config.ts';
import type { Ball, ServerMessage } from '../../shared/types.ts';

/** Boots a real server with a throwaway in-memory database, ignoring whatever is in the environment. */
export async function boot(overrides: Partial<Config> = {}, llmEnv: Record<string, string> = {}) {
  for (const k of ['GROQ_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'LLM_BASE_URL']) delete process.env[k];
  Object.assign(process.env, llmEnv);
  Object.assign(config, {
    databaseUrl: null, redisUrl: null, jwtSecret: null, dataDir: 'memory', ballEveryMs: 120,
    adminEmail: 'boss@test.dev', adminPassword: 'boss-password',
    testFanEmail: 'reviewer@test.dev', testFanPassword: 'reviewer-1', ...overrides,
  });
  const app = await startApp(0);
  const base = `http://localhost:${app.port}`;
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(base + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  };
  let n = 0;
  const signup = async (name = 'Fan') => {
    const r = await call('POST', '/api/auth/signup', { email: `fan${++n}@test.dev`, password: 'secret-1', name });
    if (r.status !== 201) throw new Error(`signup failed: ${JSON.stringify(r.body)}`);
    return r.body as { token: string; user: any };
  };
  return { ...app, base, call, signup };
}
export type TestApp = Awaited<ReturnType<typeof boot>>;

export function listen(app: { port: number }, query: string) {
  const ws = new WebSocket(`ws://localhost:${app.port}/ws?${query}`);
  const messages: ServerMessage[] = [];
  ws.on('message', (d) => messages.push(JSON.parse(String(d))));
  const balls = () => messages.filter((m): m is Ball => m.type === 'ball');
  return { ws, messages, balls, open: new Promise((ok, no) => { ws.once('open', ok); ws.once('error', no); }) };
}

export async function until<T>(check: () => T | Promise<T>, what: string, ms = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
