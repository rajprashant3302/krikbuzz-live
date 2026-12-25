import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { BUCKETS, OVERS_PER_INNINGS } from '../../shared/types.ts';
import type { Bucket, LeaderboardEntry, Prediction } from '../../shared/types.ts';
import { bucketFor, currentInnings } from '../../shared/scorecard.ts';
import { team } from '../../shared/teams.ts';
import { ApiError, api, getSession } from './api.ts';
import { useFeed } from './feed.ts';
import { useGlide, useSession } from './ui.tsx';

const NAMES: Record<Bucket, string> = { '0-5': 'Tight', '6-10': 'Steady', '11+': 'Big over' };

/** One list for the page: the card and "Your calls" must agree the moment a call is placed. */
let calls: Prediction[] = [];
const watchers = new Set<() => void>();
const share = (next: Prediction[]) => { calls = next; watchers.forEach((w) => w()); };
const watch = (w: () => void) => { watchers.add(w); return () => { watchers.delete(w); }; };
async function load() {
  if (!getSession()) return share([]);
  try { share((await api<{ predictions: Prediction[] }>('/matches/demo/predictions')).predictions); } catch { /* the next over tries again */ }
}

function useCalls() {
  const session = useSession();
  const f = useFeed();
  const list = useSyncExternalStore(watch, () => calls);
  const settled = f.lastOver && `${f.lastOver.round}.${f.lastOver.innings}.${f.lastOver.over}`;
  useEffect(() => { void load(); }, [session, settled]);
  return { calls: list, session };
}

export function CallCard({ onLogin }: { onLogin: () => void }) {
  const f = useFeed();
  const { calls, session } = useCalls();
  const [busy, setBusy] = useState<Bucket | null>(null);
  const [error, setError] = useState('');
  const m = f.card!;
  const inn = currentInnings(m);
  const over = inn.overs[inn.overs.length - 1];
  const started = over && !over.complete ? over : null;
  const at = (innings: number, o: number) => calls.find((c) => c.round === m.round && c.innings === innings && c.over === o);

  const nextNo = (over?.over ?? -1) + 1;
  const next = m.result ? null
    : !inn.closed && nextNo < OVERS_PER_INNINGS ? { innings: inn.innings, over: nextNo }
    : inn.innings === 1 ? { innings: 2, over: 0 } : null;
  const ballsLeft = started ? 6 - started.balls.filter((b) => b.isLegal).length : 0;
  const running = started ? at(inn.innings, started.over) : undefined;
  const mine = next ? at(next.innings, next.over) : undefined;
  const last = calls.find((c) => c.round === m.round && c.status === 'scored');

  useEffect(() => setError(''), [next?.over, next?.innings]);

  async function call(bucket: Bucket) {
    if (!session) return onLogin();
    if (!next) return;
    setBusy(bucket);
    setError('');
    try { await api('/matches/demo/predictions', { ...next, bucket }); await load(); }
    catch (e) { setError((e as ApiError).message); await load(); }
    finally { setBusy(null); }
  }

  return (
    <section className="call" aria-label="Call the next over">
      <header>
        <h2>{next ? `Call over ${next.over + 1}` : 'Last over'}</h2>
        {next && <p>{next.innings !== inn.innings ? `${team(inn.bowlingTeam).name}'s first over`
          : ballsLeft ? `Closes in ${ballsLeft} ball${ballsLeft === 1 ? '' : 's'}` : 'Closes when the next ball is bowled'}</p>}
      </header>
      {next ? (
        <div className="buckets" role="group" aria-label={`Runs in over ${next.over + 1}`}>
          {BUCKETS.map((b) => (
            <button key={b} className={mine?.bucket === b ? 'picked' : ''} aria-pressed={mine?.bucket === b}
              disabled={!!mine || busy !== null || f.link === 'offline'} onClick={() => void call(b)}>
              <b>{b.replace('-', '–')}</b><span>{NAMES[b]}</span>
            </button>
          ))}
        </div>
      ) : <p className="note">Calls open again when the next match starts.</p>}
      <p className="call-note" role="status">
        {error || (mine ? `You called ${mine.bucket.replace('-', '–')}. Right gets 10 points, one bucket off gets 3.` : 'Runs off the over, extras included. 10 points for the right bucket, 3 for the next one.')}
      </p>
      {started && running && <Tracker runs={started.runs} bucket={running.bucket} over={started.over} />}
      {!running && last && <p className="last-call" key={last.over}>Over {last.over + 1} went for {last.overRuns}. {last.points ? `You got ${last.points} points.` : 'No points this time.'}</p>}
    </section>
  );
}

function Tracker({ runs, bucket, over }: { runs: number; bucket: Bucket; over: number }) {
  const now = bucketFor(runs);
  return (
    <div className="tracker">
      <p>Over {over + 1}: you called <b>{bucket.replace('-', '–')}</b>, it's <b>{runs}</b> so far</p>
      <div className="track" aria-hidden="true">
        {BUCKETS.map((b) => <span key={b} className={`${b === bucket ? 'want' : ''}${b === now ? ' now' : ''}`} />)}
        <i style={{ left: `${Math.min(97, (Math.min(runs, 16) / 16.5) * 100)}%` }} />
      </div>
    </div>
  );
}

export function Leaderboard() {
  const f = useFeed();
  const session = useSession();
  const [scope, setScope] = useState<'match' | 'overall'>('match');
  const [data, setData] = useState<{ leaderboard: LeaderboardEntry[]; me: LeaderboardEntry | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const round = f.card!.round;
  const load = useCallback(async () => {
    try { setData(await api(`/matches/demo/leaderboard?scope=${scope}`)); setFailed(false); } catch { setFailed(true); }
  }, [scope, session, round]);
  useEffect(() => { void load(); }, [load, f.boards]);
  const rows = data?.leaderboard.slice(0, 20) ?? [];
  const list = useGlide<HTMLOListElement>(rows.map((r) => r.userId).join());
  const me = data?.me && !rows.some((r) => r.userId === data.me!.userId) ? data.me : null;

  return (
    <section className="leaders">
      <header>
        <h2>Leaderboard</h2>
        <div className="switch" role="group" aria-label="Leaderboard period">
          <button aria-pressed={scope === 'match'} onClick={() => setScope('match')}>This match</button>
          <button aria-pressed={scope === 'overall'} onClick={() => setScope('overall')}>All time</button>
        </div>
      </header>
      {!data && !failed && <div className="skeleton rows" aria-label="Loading leaderboard" />}
      {failed && !data && <p className="empty">The leaderboard did not load. <button className="link" onClick={() => void load()}>Try again</button></p>}
      {data && !rows.length && <p className="empty">Nobody has called an over yet. Be the first.</p>}
      <ol ref={list}>
        {[...rows, ...(me ? [me] : [])].map((r) => (
          <li key={r.userId} data-id={r.userId} className={r.userId === session?.user.id ? 'me' : ''}>
            <span className="rank">{r.rank}</span>
            <span className="name">{r.name}<small>{r.exact} exact from {r.predictions}</small></span>
            <b>{r.points}</b>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function MyCalls() {
  const { calls, session } = useCalls();
  const m = useFeed().card!;
  if (!session || !calls.length) return null;
  const side = (i: number) => (i === 1 ? m.innings[0]!.battingTeam : m.innings[0]!.bowlingTeam);
  return (
    <section className="my-calls">
      <h2>Your calls</h2>
      <ul>{calls.map((c) => (
        <li key={`${c.innings}-${c.over}`}>
          <span>{side(c.innings)} over {c.over + 1}</span><span>{c.bucket.replace('-', '–')}</span>
          <span>{c.status === 'open' ? 'Waiting' : c.status === 'void' ? 'Not bowled' : `Went for ${c.overRuns}`}</span>
          <b className={`p${c.points ?? ''}`}>{c.points === null ? '' : `+${c.points}`}</b>
        </li>))}
      </ul>
    </section>
  );
}
