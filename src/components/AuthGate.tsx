import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { App as Native } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { ArrowLeft, Check, Eye, EyeOff, Mail, Lock, User } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { friendlyAuthError, passwordStrength, validEmail, validUsername } from '../lib/validation';
import Logo from './Logo';
import LoveFx from './LoveFx';
import Mascot from './Mascot';
import Splash from './Splash';

type Mode = 'signin' | 'signup' | 'forgot' | 'reset';
const TITLE: Record<Mode, string> = {
  signin: 'Welcome back', signup: 'Create your account', forgot: 'Reset your password', reset: 'Choose a new password',
};
const ACTION: Record<Mode, string> = {
  signin: 'Sign in', signup: 'Create account', forgot: 'Email me a link', reset: 'Save password',
};

export default function AuthGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [mode, setMode] = useState<Mode>('signin');
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);

  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => setSession(data.session)).catch(() => setSession(null));
    const { data } = supabase.auth.onAuthStateChange((event, next) => {
      setSession(next ?? null);
      if (event === 'PASSWORD_RECOVERY') setMode('reset');
      if (event === 'SIGNED_OUT') setMode('signin');
    });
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

  const strength = useMemo(() => passwordStrength(password), [password]);

  if (session === undefined) return <Splash ready={false} />;
  if (session && mode !== 'reset') return <div key={session.user?.id ?? 'in'} className="contents">{children}</div>;

  const go = (next: Mode) => { setMode(next); setNote(null); setPassword(''); setConfirm(''); setShow(false); };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setNote(null);
    if (mode === 'signin' || mode === 'signup' || mode === 'forgot') {
      if (!validEmail(email)) return setNote({ text: 'Enter a valid email address.', bad: true });
    }
    if (mode === 'signin' && !password) return setNote({ text: 'Enter your password.', bad: true });
    if (mode === 'signup') {
      if (username && !validUsername(username)) return setNote({ text: 'Username: 3-30 characters, letters, numbers and underscores.', bad: true });
      if (password.length < 8) return setNote({ text: 'Use at least 8 characters for your password.', bad: true });
      if (password !== confirm) return setNote({ text: 'The two passwords do not match.', bad: true });
      if (!agree) return setNote({ text: 'Please accept the Terms and Privacy Policy to continue.', bad: true });
    }
    if (mode === 'reset') {
      if (password.length < 8) return setNote({ text: 'Use at least 8 characters for your password.', bad: true });
      if (password !== confirm) return setNote({ text: 'The two passwords do not match.', bad: true });
    }
    setBusy(true);
    try {
      if (mode === 'signin') {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw error;
      } else if (mode === 'signup') {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(), password,
          options: { data: { full_name: name.trim(), username: username.trim().toLowerCase() || undefined } },
        });
        if (error) throw error;
        if (!data.session) setNote({ text: 'Check your email to confirm your account, then sign in.', bad: false });
      } else if (mode === 'forgot') {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: Capacitor.isNativePlatform() ? 'omux://reset' : location.origin,
        });
        if (error) throw error;
        setNote({ text: 'If that email has an account, a reset link is on its way.', bad: false });
      } else {
        const { error } = await supabase.auth.updateUser({ password });
        if (error) throw error;
        setMode('signin');
        setPassword(''); setConfirm('');
        setNote({ text: 'Password saved. Sign in with your new password.', bad: false });
      }
    } catch (error) {
      setNote({ text: friendlyAuthError(error instanceof Error ? error.message : ''), bad: true });
    } finally {
      setBusy(false);
    }
  };

  const signup = mode === 'signup';
  return (
    <div className="auth gate">
      <LoveFx />
      <form onSubmit={submit} noValidate>
        <div className="auth-hero"><Mascot size={108} state="idle" /></div>
        <div className="auth-brand"><Logo size={28} /><span>Muxi</span></div>
        <h1>{TITLE[mode]}</h1>
        <p className="auth-sub">
          {mode === 'signin' && 'Sign in to continue your conversations.'}
          {signup && 'A few details and you are ready to chat.'}
          {mode === 'forgot' && 'We will email you a secure link to reset it.'}
          {mode === 'reset' && 'Pick a strong password you have not used before.'}
        </p>

        {signup && (
          <>
            <label className="field" htmlFor="auth-name">Full name
              <span className="input-wrap"><User /><input id="auth-name" value={name} maxLength={100} autoComplete="name" placeholder="Your name" onChange={(e) => setName(e.target.value)} /></span>
            </label>
            <label className="field" htmlFor="auth-username">Username <small>optional</small>
              <span className="input-wrap"><User /><input id="auth-username" value={username} maxLength={30} autoComplete="username" placeholder="yourname" onChange={(e) => setUsername(e.target.value.toLowerCase())} /></span>
            </label>
          </>
        )}

        {mode !== 'reset' && (
          <label className="field" htmlFor="auth-email">Email
            <span className="input-wrap"><Mail /><input id="auth-email" type="email" inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="username" maxLength={254} placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} required /></span>
          </label>
        )}

        {mode !== 'forgot' && (
          <label className="field" htmlFor="auth-password">{mode === 'reset' ? 'New password' : 'Password'}
            <span className="input-wrap"><Lock />
              <input id="auth-password" type={show ? 'text' : 'password'} autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                placeholder={mode === 'signin' ? 'Your password' : 'At least 8 characters'}
                minLength={mode === 'signin' ? undefined : 8} value={password} onChange={(e) => setPassword(e.target.value)} required />
              <button type="button" className="icon" aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow(!show)}>{show ? <EyeOff /> : <Eye />}</button>
            </span>
          </label>
        )}

        {(signup || mode === 'reset') && (
          <>
            <div className="strength" aria-label={`Password strength: ${strength.label}`}>
              <div className="strength-bars">{[0, 1, 2, 3].map((i) => <i key={i} className={i < strength.score ? `on s${strength.score}` : ''} />)}</div>
              <span>{password ? strength.label : 'Password strength'}</span>
            </div>
            {password && strength.hints.length > 0 && (
              <ul className="hints">{strength.hints.map((h) => <li key={h}>{h}</li>)}</ul>
            )}
            <label className="field" htmlFor="auth-confirm">Confirm password
              <span className="input-wrap"><Lock />
                <input id="auth-confirm" type={show ? 'text' : 'password'} autoComplete="new-password" placeholder="Repeat your password"
                  value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
                {confirm && confirm === password && <Check className="ok-tick" aria-label="Passwords match" />}
              </span>
            </label>
          </>
        )}

        {signup && (
          <>
            <label className="check">
              <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
              <span>I agree to the Terms of Service and Privacy Policy.</span>
            </label>
            <details className="legal">
              <summary>Terms of Service</summary>
              <p>Muxi is a personal AI assistant. You are responsible for how you use it. Do not use it to break the law, harm others, or try to extract hidden system details. We may suspend accounts that abuse the service.</p>
            </details>
            <details className="legal">
              <summary>Privacy Policy</summary>
              <p>Your chats, files and memories belong to your account. They are used to run Muxi for you and are not sold. You can export or delete them from Account in the menu. Voice and search features send audio or queries to the providers that power those tools.</p>
            </details>
          </>
        )}

        {note && <p role="status" className={note.bad ? 'note bad' : 'note'}>{note.text}</p>}

        <button className="primary" disabled={busy}>{busy ? 'One moment…' : ACTION[mode]}</button>

        {mode === 'signin' && (
          <>
            <button type="button" className="text" onClick={() => go('signup')}>Create an account</button>
            <button type="button" className="text" onClick={() => go('forgot')}>Forgot password?</button>
          </>
        )}
        {(signup || mode === 'forgot') && (
          <button type="button" className="text back" onClick={() => go('signin')}><ArrowLeft /> Back to sign in</button>
        )}
      </form>
    </div>
  );
}
