import { useEffect, useState } from 'react';
import { ApiError, api, setSession } from './api.ts';
import type { Session } from './api.ts';
import { Icon, Sheet, useSession } from './ui.tsx';

export function Account({ onClose }: { onClose: () => void }) {
  const session = useSession();
  return session
    ? <Sheet title={session.user.name} onClose={onClose}><Profile session={session} onClose={onClose} /></Sheet>
    : <Sheet title="Join the stands" onClose={onClose}><LoginForm onDone={onClose} /></Sheet>;
}

function LoginForm({ onDone }: { onDone: () => void }) {
  const [mode, setMode] = useState<'signup' | 'login'>('signup');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setError('');
    try { setSession(await api<Session>(`/auth/${mode}`, data)); onDone(); }
    catch (x) { setError((x as ApiError).message); }
    finally { setBusy(false); }
  }
  return (
    <form className="login" onSubmit={submit}>
      <div className="switch" role="group" aria-label="New or returning">
        <button type="button" aria-pressed={mode === 'signup'} onClick={() => { setMode('signup'); setError(''); }}>Sign up</button>
        <button type="button" aria-pressed={mode === 'login'} onClick={() => { setMode('login'); setError(''); }}>Log in</button>
      </div>
      {mode === 'signup' && <label>Name<input name="name" required maxLength={40} autoComplete="nickname" /></label>}
      <label>Email<input name="email" type="email" required autoComplete="email" /></label>
      <label>Password<input name="password" type="password" required minLength={mode === 'signup' ? 6 : 1} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} /></label>
      <p className="form-note" role="alert">{error}</p>
      <button className="primary" disabled={busy}>{mode === 'signup' ? 'Sign up' : 'Log in'}</button>
    </form>
  );
}

const OUTCOMES = [['wicket', 'Wicket'], ['six', 'Six'], ['four', 'Four'], ['single', 'Single'], ['dot', 'Dot'], ['wide', 'Wide'], ['no-ball', 'No-ball']] as const;

function Profile({ session, onClose }: { session: Session; onClose: () => void }) {
  const [note, setNote] = useState('');
  const simulate = async (outcome: string) => {
    try { await api('/matches/demo/simulate', { outcome }); setNote(`Bowled: ${outcome}`); } catch (e) { setNote((e as Error).message); }
  };
  return (
    <div className="profile">
      <p className="note">{session.user.email}</p>
      <WicketAlerts />
      {session.user.role === 'admin' && (
        <section><h3>Bowl a ball now</h3><div className="outcomes">{OUTCOMES.map(([o, name]) => <button key={o} onClick={() => void simulate(o)}>{name}</button>)}</div>
          <p className="form-note" role="status">{note}</p></section>
      )}
      <button className="secondary" onClick={() => { setSession(null); onClose(); }}>Log out</button>
    </div>
  );
}

const keyBytes = (k: string) => Uint8Array.from(atob(k.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

function WicketAlerts() {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const [on, setOn] = useState<boolean | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => {
    if (supported) void navigator.serviceWorker.getRegistration().then(async (r) => setOn(!!(await r?.pushManager.getSubscription())));
  }, [supported]);
  if (!supported) return <p className="note">Wicket alerts need the installed app on iPhone. Use Share, then Add to Home Screen.</p>;

  async function toggle() {
    setNote('');
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg) throw new Error('Alerts are not ready yet. Reload the page and try again.');
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await api('/push/unsubscribe', { endpoint: sub.endpoint });
        await sub.unsubscribe();
        return setOn(false);
      }
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked. Allow them in your browser settings.');
      const { publicKey } = await api<{ publicKey: string }>('/push/key');
      const fresh = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
      await api('/push/subscribe', fresh.toJSON());
      setOn(true);
    } catch (e) { setNote((e as Error).message); }
  }
  return (
    <section>
      <button className="alerts" role="switch" aria-checked={!!on} onClick={() => void toggle()}><Icon name="bell" /><span>Wicket alerts</span><i /></button>
      <p className="form-note" role="alert">{note}</p>
    </section>
  );
}
