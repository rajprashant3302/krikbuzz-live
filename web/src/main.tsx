import '@fontsource-variable/anek-latin/standard.css';
import './styles.css';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { currentInnings } from '../../shared/scorecard.ts';
import { team } from '../../shared/teams.ts';
import { Account } from './Account.tsx';
import { BallFeed, Scorecard } from './Scorebook.tsx';
import { CallCard, Leaderboard, MyCalls } from './Predict.tsx';
import { MiniBoard, Stage } from './Stage.tsx';
import { Ask, Chat } from './Talk.tsx';
import { feed, useFeed } from './feed.ts';
import { Icon, useMedia, useSession } from './ui.tsx';

const TABS = [['live', 'Live'], ['card', 'Scorecard'], ['call', 'Call it'], ['chat', 'Chat'], ['ask', 'Ask']] as const;
type Tab = (typeof TABS)[number][0];
const tabFromHash = (): Tab => TABS.find(([t]) => `#${t}` === location.hash)?.[0] ?? 'live';

function useTheme() {
  const [theme, set] = useState(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem('krikbuzz.theme'); } catch { /* use the system setting */ }
    return saved ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day');
  });
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  return [theme, () => {
    const next = theme === 'day' ? 'night' : 'day';
    try { localStorage.setItem('krikbuzz.theme', next); } catch { /* lasts for this visit */ }
    set(next);
  }] as const;
}

/** Speaks up for the moments that matter. Reading out every ball would drown a screen reader. */
function Announcer() {
  const b = useFeed().fresh;
  let say = '';
  if (b) {
    const score = `${team(b.battingTeam).name} ${b.score.runs} for ${b.score.wickets}`;
    if (b.wicket) say = `Wicket. ${b.wicket.playerOut.name} ${b.wicket.kind}. ${score}.`;
    else if (b.batRuns >= 4) say = `${b.batRuns === 6 ? 'Six' : 'Four'} by ${b.striker.name}. ${score}.`;
    else if (b.overEnd) say = `End of over ${b.over + 1}. ${score}.`;
  }
  return <p className="sr" role="status">{say}</p>;
}

function LinkNote() {
  const f = useFeed();
  const text = f.link === 'offline' ? "You're offline. This is the last score we have."
    : f.link === 'reconnecting' ? 'Connection lost. Getting you back in.'
    : f.caughtUp > 1 ? `Back live. Caught up on ${f.caughtUp} balls.` : '';
  return <div className={`link-note ${f.link}${text ? ' show' : ''}`} role="status">{text}</div>;
}

function App() {
  const f = useFeed();
  const session = useSession();
  const [theme, flip] = useTheme();
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [account, setAccount] = useState(false);
  const desktop = useMedia('(min-width: 900px)');
  const wide = useMedia('(min-width: 1280px)');
  const login = () => setAccount(true);

  useEffect(() => {
    const on = () => setTab(tabFromHash());
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    const m = f.card;
    if (!m) return;
    const i = currentInnings(m);
    document.title = `${i.battingTeam} ${i.runs}/${i.wickets} · Krikbuzz Live`;
  });

  const shown: Tab = wide && tab === 'chat' ? 'live' : tab;
  const go = (t: Tab) => { history.replaceState(null, '', `#${t}`); setTab(t); scrollTo({ top: 0 }); };

  return (
    <div className="app" data-tab={shown}>
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to the match</a>
      <header className="top">
        <span className="wordmark">krikbuzz<b>live</b></span>
        {f.link === 'live' && <span className="watching"><i />{f.viewers.toLocaleString('en-IN')} watching</span>}
        <button className="icon-btn" onClick={flip} aria-label={theme === 'day' ? 'Turn the floodlights on' : 'Back to daylight'}><Icon name={theme === 'day' ? 'lights' : 'sun'} /></button>
        <button className="icon-btn" onClick={() => setAccount(true)} aria-label={session ? `Account, ${session.user.name}` : 'Log in or sign up'}>
          {session ? <span className="initial">{[...session.user.name][0]!.toUpperCase()}</span> : <Icon name="user" />}
        </button>
      </header>
      <LinkNote />
      <Announcer />

      {!f.card || (!f.card.lastSeq && f.link !== 'live') ? <Opening failed={f.link === 'failed' || f.link === 'offline'} /> : (
        <main id="main" tabIndex={-1}>
          {(desktop || shown === 'live') && <Stage />}
          <div className="panel" key={shown}>
            {!desktop && shown !== 'live' && <MiniBoard m={f.card} />}
            {shown === 'live' && <><CallCard onLogin={login} /><BallFeed /></>}
            {shown === 'card' && <Scorecard />}
            {shown === 'call' && <div className="call-page"><CallCard onLogin={login} /><Leaderboard /><MyCalls /></div>}
            {shown === 'chat' && <Chat onLogin={login} />}
            {shown === 'ask' && <Ask />}
          </div>
          {wide && <aside><Chat onLogin={login} /></aside>}
        </main>
      )}

      <nav className="tabs" aria-label="Match centre">
        {TABS.filter(([t]) => !(wide && t === 'chat')).map(([t, name]) => (
          <button key={t} aria-current={shown === t ? 'page' : undefined} onClick={() => go(t)}><Icon name={t} /><span>{name}</span></button>
        ))}
      </nav>
      {account && <Account onClose={() => setAccount(false)} />}
    </div>
  );
}

function Opening({ failed }: { failed: boolean }) {
  return (
    <main id="main" className="opening" tabIndex={-1}>
      {failed ? (
        <div className="empty"><p>We can't reach the ground. Check your connection.</p><button className="primary" onClick={feed.retryNow}>Try again</button></div>
      ) : <div aria-label="Loading the match"><div className="skeleton board-shape" /><div className="skeleton ground-shape" /><div className="skeleton rows" /></div>}
    </main>
  );
}

feed.start();
createRoot(document.getElementById('root')!).render(<App />);
if (import.meta.env.PROD && 'serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(() => {});
