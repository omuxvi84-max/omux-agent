import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { App as Native } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { Eye, EyeOff } from 'lucide-react';
import { supabase } from '../lib/supabase';
import Logo from './Logo';

type Mode = 'signin' | 'signup' | 'forgot' | 'reset';
const TITLE: Record<Mode, string> = { signin: 'Welcome back', signup: 'Create your account', forgot: 'Reset your password', reset: 'Choose a new password' };
const ACTION: Record<Mode, string> = { signin: 'Sign in', signup: 'Create account', forgot: 'Email me a link', reset: 'Save password' };

export default function AuthGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);

  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((event, next) => {
      setSession(next);
      if (event === 'PASSWORD_RECOVERY') setMode('reset');
      if (event === 'SIGNED_OUT') setMode('signin');
    });
    // Password-reset emails open the Android app through omux://
    const link = Capacitor.isNativePlatform() ? Native.addListener('appUrlOpen', async ({ url }) => {
      const params = new URLSearchParams(url.split('#')[1] ?? '');
      const access_token = params.get('access_token');
      const refresh_token = params.get('refresh_token');
      if (!access_token || !refresh_token) return;
      const { error } = await supabase.auth.setSession({ access_token, refresh_token });
      if (error) setNote({ text: 'That link has expired. Request a new one.', bad: true });
      else if (params.get('type') === 'recovery') setMode('reset');
    }) : null;
    return () => { data.subscription.unsubscribe(); void link?.then((l) => l.remove()); };
  }, []);

  if (session === undefined) return <div className="auth"><Logo size={52} /></div>;
  if (session && mode !== 'reset') return <div key={session.user.id} className="contents">{children}</div>;

  const go = (next: Mode) => { setMode(next); setNote(null); setPassword(''); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNote(null);
    try {
      if (mode === 'signin') {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      } else if (mode === 'signup') {
        const { data, error } = await supabase.auth.signUp({ email, password });
        if (error) throw error;
        if (!data.session) setNote({ text: 'Check your email to confirm your account, then sign in.', bad: false });
      } else if (mode === 'forgot') {
        const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: Capacitor.isNativePlatform() ? 'omux://reset' : location.origin });
        if (error) throw error;
        setNote({ text: 'If that email has an account, a reset link is on its way.', bad: false });
      } else {
        const { error } = await supabase.auth.updateUser({ password });
        if (error) throw error;
        setMode('signin');
        setPassword('');
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : '';
      setNote({ text: text === 'Invalid login credentials' ? 'That email and password do not match.' : /fetch/i.test(text) ? 'Could not connect. Check your internet and try again.' : text || 'Something went wrong. Please try again.', bad: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth">
      <form onSubmit={submit}>
        <Logo size={52} />
        <h1>{TITLE[mode]}</h1>
        {mode !== 'reset' && (
          <label>Email<input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
        )}
        {mode !== 'forgot' && (
          <label>{mode === 'reset' ? 'New password' : 'Password'}
            <span className="password">
              <input type={show ? 'text' : 'password'} autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} minLength={mode === 'signin' ? undefined : 8} value={password} onChange={(e) => setPassword(e.target.value)} required />
              <button type="button" className="icon" aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow(!show)}>{show ? <EyeOff /> : <Eye />}</button>
            </span>
            {(mode === 'signup' || mode === 'reset') && <small>At least 8 characters</small>}
          </label>
        )}
        {note && <p role="status" className={note.bad ? 'note bad' : 'note'}>{note.text}</p>}
        <button className="primary" disabled={busy}>{busy ? 'One moment…' : ACTION[mode]}</button>
        {mode === 'signin' && <><button type="button" className="text" onClick={() => go('signup')}>Create an account</button><button type="button" className="text" onClick={() => go('forgot')}>Forgot password?</button></>}
        {(mode === 'signup' || mode === 'forgot') && <button type="button" className="text" onClick={() => go('signin')}>Back to sign in</button>}
      </form>
    </div>
  );
}
