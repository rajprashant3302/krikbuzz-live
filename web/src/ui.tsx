import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { Ball } from '../../shared/types.ts';
import { getSession, onSession } from './api.ts';

export const useSession = () => useSyncExternalStore(onSession, getSession);

export function useMedia(query: string) {
  const [hit, set] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => set(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return hit;
}

const PATHS: Record<string, ReactNode> = {
  live: <><circle cx="12" cy="12" r="8.500" /><path d="M9 4.200c2.200 5 2.200 10.600 0 15.600M15 4.200c-2.200 5-2.200 10.600 0 15.600" /></>,
  card: <><path d="M4 5h16v14H4zM4 10h16M10 10v9" /></>,
  call: <><path d="M12 3v11M8 6v8M16 6v8M5 9v5c0 4 3 7 7 7s7-3 7-7V9" /></>,
  chat: <path d="M4 5h16v11h-9l-4 4v-4H4z" />,
  ask: <><path d="M8.500 9a3.500 3.500 0 1 1 5 3.200c-1 .5-1.500 1.200-1.500 2.300" /><path d="M12 18.500v.1" /></>,
  mic: <><path d="M12 3.500a2.500 2.500 0 0 0-2.500 2.500v5a2.500 2.500 0 0 0 5 0V6A2.500 2.500 0 0 0 12 3.500zM6 11a6 6 0 0 0 12 0M12 17v3.500" /></>,
  send: <path d="M5 12h13M13 6.500l5.500 5.500-5.500 5.500" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.600 5.600 7 7M17 17l1.400 1.400M18.400 5.600 17 7M7 17l-1.400 1.400" /></>,
  lights: <><path d="M6 4h12v6H6zM12 10v11M9 21h6M10 4v6M14 4v6M6 7h12" /></>,
  user: <><circle cx="12" cy="8.500" r="3.700" /><path d="M4.500 20c.8-4 3.700-6 7.500-6s6.700 2 7.500 6" /></>,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  bell: <path d="M6 16V11a6 6 0 0 1 12 0v5l1.500 2h-15zM10.500 20.500h3" />,
};
export const Icon = ({ name }: { name: string }) => (
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">{PATHS[name]}</svg>
);

export function ballMark(b: Ball): { text: string; kind: string; say: string } {
  if (b.wicket) return { text: 'W', kind: 'wicket', say: 'wicket' };
  if (b.extraType === 'wide') return { text: 'wd', kind: 'extra', say: 'wide' };
  if (b.extraType === 'no-ball') return { text: b.batRuns ? `n${b.batRuns}` : 'nb', kind: 'extra', say: `no-ball, ${b.runs} runs` };
  if (b.extraType) return { text: `${b.extraType === 'bye' ? 'b' : 'lb'}${b.extras}`, kind: 'extra', say: `${b.extras} ${b.extraType}` };
  if (b.batRuns === 0) return { text: '0', kind: 'dot', say: 'no run' };
  return { text: String(b.batRuns), kind: b.batRuns === 4 ? 'four' : b.batRuns === 6 ? 'six' : 'run', say: `${b.batRuns} runs` };
}
export function Disc({ ball }: { ball: Ball }) {
  const m = ballMark(ball);
  return <span className={`disc ${m.kind}`}><span aria-hidden="true">{m.text}</span><span className="sr">{m.say}</span></span>;
}

/** Digits on tin plates. Remounting a plate when its digit changes is what makes it swing. */
export function Plates({ value, pad = 1, small, label }: { value: number | string; pad?: number; small?: boolean; label: string }) {
  const chars = [...String(value).padStart(pad, ' ')];
  return (
    <span className={`plates${small ? ' small' : ''}`} role="text" aria-label={`${label} ${value}`}>
      {chars.map((c, i) => (c === '.' || c === '/'
        ? <span key={chars.length - i} className="dot-sep" aria-hidden="true">{c}</span>
        : <span key={chars.length - i} className="hook" aria-hidden="true"><span key={c} className={`plate${c === ' ' ? ' blank' : ''}`}>{c}</span></span>
      ))}
    </span>
  );
}

/** Rows glide to their new place when the order changes. */
export function useGlide<T extends HTMLElement>(order: string) {
  const ref = useRef<T>(null);
  const tops = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const next = new Map<string, number>();
    for (const el of ref.current?.children ?? []) {
      const row = el as HTMLElement;
      const id = row.dataset.id!;
      next.set(id, row.offsetTop);
      const was = tops.current.get(id);
      if (!still && was !== undefined && was !== row.offsetTop) {
        row.animate([{ transform: `translateY(${was - row.offsetTop}px)` }, { transform: 'none' }], { duration: 520, easing: 'cubic-bezier(.2,.8,.2,1)' });
      }
    }
    tops.current = next;
  }, [order]);
  return ref;
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="sheet" aria-label={title} onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}>
      <div className="sheet-body">
        <header><h2>{title}</h2><button className="icon-btn" onClick={() => ref.current?.close()} aria-label="Close"><Icon name="close" /></button></header>
        {children}
      </div>
    </dialog>
  );
}
