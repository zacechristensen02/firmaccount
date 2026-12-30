// Database mode entry point: sign in, then load what this person is allowed to see, then show the app.
// STATUS: written, NOT yet run against a Supabase project (none is connected). The store it hands to <App> is tested.
import type { SupabaseClient } from '@supabase/supabase-js';
import { useEffect, useState, type FormEvent } from 'react';
import { RemoteAppStore } from '../data/appStore';
import { connect, type RemoteConfig } from '../data/supabase';
import { App } from './App';

type Phase = { k: 'starting' } | { k: 'signed_out' } | { k: 'mfa'; factorId: string } | { k: 'loading' } | { k: 'ready'; store: RemoteAppStore } | { k: 'blocked'; message: string };

export function RemoteGate({ cfg }: { cfg: RemoteConfig }) {
  const [client, setClient] = useState<SupabaseClient | null>(null);
  const [store, setStore] = useState<RemoteAppStore | null>(null);
  const [phase, setPhase] = useState<Phase>({ k: 'starting' });
  const [f, setF] = useState({ email: '', password: '', code: '' }); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);

  // After a session exists: require the second factor if the account has one, then load the snapshot.
  const proceed = async (c: SupabaseClient, st: RemoteAppStore) => {
    const { data: aal } = await c.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aal && aal.nextLevel === 'aal2' && aal.currentLevel !== 'aal2') {
      const { data } = await c.auth.mfa.listFactors();
      const totp = data?.totp?.[0];
      if (totp) return setPhase({ k: 'mfa', factorId: totp.id });
    }
    setPhase({ k: 'loading' });
    try { await st.refresh(); setPhase({ k: 'ready', store: st }); } catch (e) { setPhase({ k: 'blocked', message: (e as Error).message }); }
  };

  useEffect(() => {
    let live = true;
    connect(cfg).then(async ({ client: c, backend }) => {
      if (!live) return;
      const st = new RemoteAppStore(backend); setClient(c); setStore(st);
      const { data } = await c.auth.getSession();
      if (data.session) await proceed(c, st); else setPhase({ k: 'signed_out' });
    }).catch((e) => live && setPhase({ k: 'blocked', message: `Could not start: ${(e as Error).message}` }));
    return () => { live = false; };
  }, [cfg]);

  const signIn = async (e: FormEvent) => {
    e.preventDefault(); if (!client || !store) return; setBusy(true); setErr('');
    const { error } = await client.auth.signInWithPassword({ email: f.email.trim(), password: f.password });
    setBusy(false); setF((x) => ({ ...x, password: '' }));
    if (error) return setErr('Sign-in failed. Check your email and password.');
    await proceed(client, store);
  };
  const verify = async (e: FormEvent) => {
    e.preventDefault(); if (!client || !store || phase.k !== 'mfa') return; setBusy(true); setErr('');
    const { error } = await client.auth.mfa.challengeAndVerify({ factorId: phase.factorId, code: f.code.trim() });
    setBusy(false); setF((x) => ({ ...x, code: '' }));
    if (error) return setErr('That code was not accepted. Try the current code from your authenticator app.');
    await proceed(client, store);
  };
  const signOut = async () => { await client?.auth.signOut(); setPhase({ k: 'signed_out' }); };

  if (phase.k === 'ready') return <App store={phase.store} />;
  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: '100%', padding: 16 }}>
      <div className="card pad" style={{ width: 'min(380px, 100%)', display: 'grid', gap: 12 }}>
        <div className="brand" style={{ padding: 0 }}><span className="brand-mark">F</span>Firmaccount</div>
        {(phase.k === 'starting' || phase.k === 'loading') && <p className="muted" style={{ margin: 0 }}>{phase.k === 'starting' ? 'Connecting…' : 'Loading your data…'}</p>}
        {phase.k === 'signed_out' && <form onSubmit={signIn} style={{ display: 'grid', gap: 10 }}>
          <label className="field"><span>Email</span><input type="email" autoComplete="username" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
          <label className="field"><span>Password</span><input type="password" autoComplete="current-password" required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>
          <button className="btn primary" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          <p className="muted small" style={{ margin: 0 }}>Accounts are created by an administrator. There is no self sign-up.</p>
        </form>}
        {phase.k === 'mfa' && <form onSubmit={verify} style={{ display: 'grid', gap: 10 }}>
          <label className="field"><span>6-digit code from your authenticator app</span><input inputMode="numeric" autoComplete="one-time-code" required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></label>
          <button className="btn primary" type="submit" disabled={busy}>Verify</button>
        </form>}
        {phase.k === 'blocked' && <><p className="note bad" style={{ margin: 0 }}>{phase.message}</p><button className="btn" onClick={signOut}>Sign out</button></>}
        {err && <p className="note bad" style={{ margin: 0 }} role="alert">{err}</p>}
      </div>
    </div>
  );
}
