import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, api } from './api.ts';
import { useFeed } from './feed.ts';
import { Icon, useSession } from './ui.tsx';

const hue = (id: number) => (id * 137) % 360;

export function Chat({ onLogin }: { onLogin: () => void }) {
  const f = useFeed();
  const session = useSession();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [wait, setWait] = useState(0);
  const [failed, setFailed] = useState(false);
  const [sending, setSending] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);

  const load = () => { setFailed(false); f.loadChat().catch(() => setFailed(true)); };
  useEffect(load, []);
  useLayoutEffect(() => {
    // Follow new messages only for someone already reading the newest ones.
    if (list.current && pinned.current) list.current.scrollTop = list.current.scrollHeight;
  }, [f.chat]);
  useEffect(() => {
    if (!wait) return;
    const t = setTimeout(() => { setWait(wait - 1); if (wait === 1) setError(''); }, 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return onLogin();
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError('');
    try {
      await api('/matches/demo/chat', { text: body });
      setText('');
      pinned.current = true;
    } catch (x) {
      const err = x as ApiError;
      setError(err.message);
      if (err.status === 429) setWait(err.retryAfter || 5);
    } finally { setSending(false); }
  }

  return (
    <section className="chat" aria-label="Fan chat">
      <h2 className="chat-title">In the stands</h2>
      <ol ref={list} tabIndex={0} aria-live="off" onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
      }}>
        {!f.chat && !failed && <li className="skeleton rows" aria-label="Loading chat" />}
        {failed && !f.chat && <li className="empty">Chat did not load. <button className="link" onClick={load}>Try again</button></li>}
        {f.chat?.length === 0 && <li className="empty">It's quiet in the stands. Start the noise.</li>}
        {f.chat?.map((m, i) => {
          const same = f.chat![i - 1]?.user.id === m.user.id;
          return (
            <li key={m.id} className={`${m.user.id === session?.user.id ? 'mine' : ''}${same ? ' same' : ''}`}>
              {!same && <span className="from" style={{ '--h': hue(m.user.id) } as React.CSSProperties}>{m.user.name}</span>}
              <p>{m.text}</p>
            </li>
          );
        })}
      </ol>
      <p className="form-note" role="alert">{error}{wait > 0 && ` Try again in ${wait}s.`}</p>
      <form className="composer" onSubmit={send}>
        <input value={text} maxLength={280} onChange={(e) => setText(e.target.value)} aria-label="Message"
          placeholder={session ? 'Say something' : 'Log in to chat'} onFocus={() => { if (!session) onLogin(); }} enterKeyHint="send" autoComplete="off" />
        <button className="send" aria-label="Send message" disabled={wait > 0 || sending || (!!session && !text.trim())}><Icon name="send" /></button>
      </form>
    </section>
  );
}

interface Reply { answer: string; answered: boolean; basedOn: { balls: number; score: string } | null }
interface Turn { id: number; q: string; reply?: Reply; error?: string }
const IDEAS = ['Who is the top scorer?', 'How many runs are needed?', 'Who has the most wickets?', 'What happened in the last over?', 'How many sixes so far?', 'Who got out last?'];

const Recognition: (new () => any) | undefined =
  typeof window === 'undefined' ? undefined : (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

// Kept outside the component so that answers survive switching tabs.
let turns: Turn[] = [];

export function Ask() {
  const [, redraw] = useState(0);
  const [q, setQ] = useState('');
  const [hearing, setHearing] = useState(false);
  const [note, setNote] = useState('');
  const mic = useRef<any>(null);
  const end = useRef<HTMLDivElement>(null);
  const update = (next: Turn[]) => { turns = next; redraw((n) => n + 1); };
  useEffect(() => () => { mic.current?.abort(); window.speechSynthesis?.cancel(); }, []);
  useEffect(() => { if (turns.length) end.current?.scrollIntoView({ block: 'nearest' }); });

  async function ask(question: string, aloud = false) {
    const text = question.trim();
    if (!text) return;
    setQ('');
    const id = Date.now();
    update([...turns, { id, q: text }].slice(-20));
    try {
      const reply = await api<Reply>('/matches/demo/ask', { question: text });
      update(turns.map((t) => (t.id === id ? { ...t, reply } : t)));
      if (aloud && 'speechSynthesis' in window) {
        const u = new SpeechSynthesisUtterance(reply.answer.replace(/(\d+)\/(\d+)/g, '$1 for $2'));
        u.lang = 'en-IN';
        speechSynthesis.cancel();
        speechSynthesis.speak(u);
      }
    } catch (e) { update(turns.map((t) => (t.id === id ? { ...t, error: (e as Error).message } : t))); }
  }

  function listen() {
    if (hearing) return mic.current?.stop();
    const r = (mic.current = new Recognition!());
    r.lang = 'en-IN';
    r.interimResults = true;
    let heard = '';
    r.onresult = (e: any) => { heard = [...e.results].map((x: any) => x[0].transcript).join(''); setQ(heard); };
    r.onerror = (e: any) => setNote(e.error === 'not-allowed' ? 'Allow the microphone in your browser to ask by voice.' : e.error === 'aborted' ? '' : "Didn't catch that. Try again or type it.");
    r.onend = () => { setHearing(false); if (heard) void ask(heard, true); };
    setNote('');
    setHearing(true);
    r.start();
  }

  return (
    <section className="ask" aria-label="Ask the match">
      <div className="ask-log" aria-live="polite">
        {!turns.length && (
          <div className="ask-intro">
            <h2>Ask the match</h2>
            <p>Answers come from the balls bowled so far. If it isn't in the scorebook, you'll be told so.</p>
          </div>
        )}
        {turns.map((t) => (
          <article key={t.id}>
            <h3>{t.q}</h3>
            {t.reply ? <p className={t.reply.answered ? 'answer' : 'answer no'}>{t.reply.answer}</p>
              : t.error ? <p className="answer no">{t.error}</p>
              : <p className="thinking"><span className="sr">Looking it up</span><i /><i /><i /></p>}
            {t.reply?.basedOn && <small>From {t.reply.basedOn.balls} balls, at {t.reply.basedOn.score}</small>}
          </article>
        ))}
        <div ref={end} />
      </div>
      <div className="ideas" role="group" aria-label="Questions to try">
        {IDEAS.map((i) => <button key={i} onClick={() => void ask(i)}>{i}</button>)}
      </div>
      <p className="form-note" role="alert">{note}</p>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); void ask(q); }}>
        <input value={q} maxLength={300} onChange={(e) => setQ(e.target.value)} aria-label="Question" placeholder={hearing ? 'Listening' : 'Ask about this match'} enterKeyHint="send" autoComplete="off" />
        {Recognition && <button type="button" className={`mic${hearing ? ' on' : ''}`} aria-pressed={hearing} aria-label={hearing ? 'Stop listening' : 'Ask by voice'} onClick={listen}><Icon name="mic" /></button>}
        <button className="send" aria-label="Ask" disabled={!q.trim()}><Icon name="send" /></button>
      </form>
    </section>
  );
}
