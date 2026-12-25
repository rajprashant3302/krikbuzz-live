import type { User } from '../../shared/types.ts';

export class ApiError extends Error {
  status: number;
  code: string;
  retryAfter: number;
  constructor(status: number, code: string, message: string, retryAfter = 0) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

export interface Session { token: string; user: User }
const KEY = 'krikbuzz.session';
let session: Session | null = null;
try { session = JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { /* private mode or damaged value */ }
const listeners = new Set<() => void>();

export const getSession = () => session;
export const onSession = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export function setSession(s: Session | null) {
  session = s;
  try { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); } catch { /* still works for this visit */ }
  listeners.forEach((f) => f());
}

export async function api<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(session ? { authorization: `Bearer ${session.token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'offline', "You're offline. Check your connection and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data.error ?? {};
    if (e.code === 'bad_token') setSession(null);
    throw new ApiError(res.status, e.code ?? 'unknown', e.message ?? 'The server did not answer properly. Try again.', e.retryAfter);
  }
  return data as T;
}
