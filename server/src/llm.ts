/**
 * A small client for any provider with an OpenAI-style chat endpoint. Providers are tried in order and
 * rested when they fail or run out of quota. Callers always have a non-AI fallback, so `complete`
 * resolves to null instead of throwing.
 */
interface Provider {
  name: string;
  baseUrl: string;
  key: string;
  model: string | null;
  /** Tried in order against the provider's own model list when no model is configured. */
  prefer: RegExp[];
  restUntil: number;
  plain: boolean;
}

export interface Request { system: string; user: string; maxTokens?: number; timeoutMs?: number; temperature?: number }

function providersFromEnv(env = process.env): Provider[] {
  const make = (name: string, baseUrl: string, key: string | undefined, model: string | undefined, prefer: RegExp[]) =>
    key ? [{ name, baseUrl, key, model: model || null, prefer, restUntil: 0, plain: false }] : [];
  return [
    ...(env.LLM_BASE_URL ? make('custom', env.LLM_BASE_URL.replace(/\/$/, ''), env.LLM_API_KEY || 'none', env.LLM_MODEL, [/./]) : []),
    ...make('groq', 'https://api.groq.com/openai/v1', env.GROQ_API_KEY, env.GROQ_MODEL,
      [/gpt-oss-20b$/, /llama.*8b.*instant/, /gpt-oss-120b/, /llama.*versatile/]),
    ...make('gemini', 'https://generativelanguage.googleapis.com/v1beta/openai', env.GEMINI_API_KEY, env.GEMINI_MODEL,
      [/flash-lite-latest$/, /gemini-[\d.]+-flash-lite$/, /flash-latest$/, /gemini-[\d.]+-flash$/]),
    ...make('openrouter', 'https://openrouter.ai/api/v1', env.OPENROUTER_API_KEY, env.OPENROUTER_MODEL,
      [/gpt-oss.*:free$/, /llama.*:free$/, /:free$/]),
  ];
}

export class Llm {
  private providers: Provider[];
  constructor(env = process.env) { this.providers = providersFromEnv(env); }

  get enabled() { return this.providers.length > 0; }
  get status() {
    return this.providers.map((p) => ({ name: p.name, model: p.model, resting: p.restUntil > Date.now() }));
  }

  /** Asks for a JSON object. Null means no provider gave one in time. */
  async json<T>(req: Request): Promise<T | null> {
    const deadline = Date.now() + (req.timeoutMs ?? 8000);
    for (const p of this.providers) {
      const left = deadline - Date.now();
      if (p.restUntil > Date.now() || left < 200) continue;
      try {
        const text = await this.call(p, req, AbortSignal.timeout(left));
        const start = text.indexOf('{');
        return JSON.parse(text.slice(start, text.lastIndexOf('}') + 1)) as T;
      } catch (e) {
        if (!(e instanceof SyntaxError)) p.restUntil = Math.max(p.restUntil, Date.now() + 5_000);
        console.warn(`llm ${p.name}: ${(e as Error).message}`);
      }
    }
    return null;
  }

  private async call(p: Provider, req: Request, signal: AbortSignal): Promise<string> {
    p.model ??= await this.discover(p, signal);
    const body: Record<string, unknown> = {
      model: p.model,
      messages: [{ role: 'system', content: req.system }, { role: 'user', content: req.user }],
      temperature: req.temperature ?? 0.2,
      max_tokens: req.maxTokens ?? 800,
    };
    if (!p.plain) {
      body.response_format = { type: 'json_object' };
      if (/gpt-oss|gemini/.test(p.model)) body.reasoning_effort = 'low';
    }
    const res = await fetch(`${p.baseUrl}/chat/completions`, {
      method: 'POST', signal, body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${p.key}` },
    });
    if (res.status === 400 && !p.plain) {
      // Some models reject the optional fields. Remember that and ask the plain way.
      p.plain = true;
      return this.call(p, req, signal);
    }
    if (!res.ok) {
      const wait = Number(res.headers.get('retry-after'));
      p.restUntil = Date.now() + (res.status === 429 ? Math.min((wait || 30) * 1000, 600_000) : res.status < 500 ? 120_000 : 10_000);
      throw new Error(`HTTP ${res.status}`);
    }
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = data.choices?.[0]?.message?.content;
    if (!text) throw new SyntaxError('empty reply');
    return text;
  }

  private async discover(p: Provider, signal: AbortSignal): Promise<string> {
    const res = await fetch(`${p.baseUrl}/models`, { signal, headers: { authorization: `Bearer ${p.key}` } });
    if (!res.ok) throw new Error(`HTTP ${res.status} listing models`);
    const { data } = (await res.json()) as { data: { id: string }[] };
    // Newest version first, since names sort by version within a family.
    const ids = data.map((m) => m.id.replace(/^models\//, '')).sort().reverse();
    for (const want of p.prefer) {
      const hit = ids.find((id) => want.test(id));
      if (hit) { console.log(`llm ${p.name}: using ${hit}`); return hit; }
    }
    throw new Error('no suitable model offered');
  }
}
