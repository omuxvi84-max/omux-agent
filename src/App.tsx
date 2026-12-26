import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as Native } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { ArrowDown, Bell, MessageCirclePlus, MoreHorizontal, Pencil, Pin, PinOff, Search, Settings as Gear, Trash2 } from 'lucide-react';
import Composer from './components/Composer';
import Logo from './components/Logo';
import MessageItem from './components/MessageItem';
import Onboarding from './components/Onboarding';
import type { SettingsPage } from './components/Settings';
import Splash from './components/Splash';
import { SkelChats, SkelForm, SkelMessages } from './components/Skeleton';

const Settings = lazy(() => import('./components/Settings'));
const Notifications = lazy(() => import('./components/Notifications'));
const Voice = lazy(() => import('./components/Voice'));
import { getProfile, ok, prefetchModels, savePrefs, tickJobs } from './lib/api';
import { readAloud, spoken } from './lib/speech';
import { supabase } from './lib/supabase';
import type { Approval, Conversation, Message, Prefs } from './lib/types';
import { useChat } from './lib/useChat';
import { useTable } from './lib/useTable';

const STARTERS = [
  { label: 'Plan my day', text: 'Help me plan my day.' },
  { label: 'Draw something', text: 'Draw a calm picture of Lake Malawi at sunrise.' },
  { label: 'Search today', text: 'Search the web for what is happening in Malawi today.', search: true },
  { label: 'Explain simply', text: 'Explain something simply.' },
];

function greet(name?: string | null) {
  const hour = new Date().getHours();
  const part = hour < 5 || hour >= 18 ? 'Good evening' : hour < 12 ? 'Good morning' : 'Good afternoon';
  const who = name?.trim().split(/\s+/)[0];
  return who ? `${part}, ${who}` : part;
}

function ago(iso: string) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(s)) return '';
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`;
  return new Date(iso).toLocaleDateString();
}

export default function App() {
  const [toast, setToast] = useState('');
  const toastTimer = useRef(0);
  const notify = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 5000);
  }, []);

  const chat = useChat(notify);
  const conversations = useTable<Conversation>('conversations', () => supabase.from('conversations').select('id,title,pinned,agent_id,last_message_at').order('pinned', { ascending: false }).order('last_message_at', { ascending: false }).limit(200));
  const approvals = useTable<Approval>('approvals', () => supabase.from('approvals').select('id,summary,tool_id,status,result,created_at,decided_at,expires_at,worker_lease_until,worker_claimed_by').in('status', ['pending', 'approved', 'completed', 'failed', 'rejected', 'cancelled']).order('created_at', { ascending: false }).limit(30));
  // Realtime is best-effort on hosted Supabase; this fallback also covers
  // workers completing while the app is in the background.
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') void approvals.reload(); };
    const id = window.setInterval(refresh, 10_000);
    document.addEventListener('visibilitychange', refresh);
    return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', refresh); };
  }, [approvals.reload]);
  const stored = useTable<{ tools: Prefs }>('preferences', () => supabase.from('preferences').select('tools'));
  const notifications = useTable<{ id: string; read_at: string | null }>('notifications', () => supabase.from('notifications').select('id,read_at').order('created_at', { ascending: false }).limit(200));

  const [local, setLocal] = useState<Prefs>({});
  const serverPrefs = useRef<Prefs>({});
  const prefs = useMemo<Prefs>(() => {
    const tools = Array.isArray(stored.rows) ? stored.rows[0]?.tools : undefined;
    const base = tools && typeof tools === 'object' && !Array.isArray(tools) ? tools : {};
    return { ...base, ...local, appearance: { ...(base.appearance ?? {}), ...(local.appearance ?? {}) } };
  }, [stored.rows, local]);
  useEffect(() => {
    const tools = Array.isArray(stored.rows) ? stored.rows[0]?.tools : undefined;
    const next = tools && typeof tools === 'object' && !Array.isArray(tools) ? tools as Prefs : {};
    const prev = serverPrefs.current;
    serverPrefs.current = next;
    setLocal((now) => {
      const keys = ['personality', 'mood', 'voice', 'appearance'] as const;
      const out = { ...now };
      let changed = false;
      for (const key of keys) {
        if (!(key in now)) continue;
        const incoming = JSON.stringify(next[key]);
        const ours = JSON.stringify(now[key]);
        const previous = JSON.stringify(prev[key]);
        if (incoming === ours || incoming !== previous) {
          delete out[key];
          changed = true;
        }
      }
      return changed ? out : now;
    });
  }, [stored.rows]);
  const setPrefs = useCallback((patch: Prefs) => {
    setLocal((now) => ({ ...now, ...patch, appearance: patch.appearance ? { ...(now.appearance ?? {}), ...patch.appearance } : now.appearance }));
    savePrefs(patch).catch(() => notify('That setting could not be saved.'));
  }, [notify]);

  // Appearance is applied to the document so every screen follows it.
  useEffect(() => {
    const look = prefs.appearance ?? {};
    const root = document.documentElement;
    root.dataset.theme = look.theme ?? 'midnight';
    root.dataset.accent = look.accent ?? 'indigo';
    root.dataset.mood = prefs.mood ?? 'steady';
    root.style.setProperty('--font-scale', String(look.fontScale ?? 1));
    root.dataset.reduceMotion = look.reduceMotion ? 'true' : 'false';
  }, [prefs.appearance, prefs.mood]);

  const [email, setEmail] = useState('');
  const [profile, setProfile] = useState<{ display_name: string | null; onboarded_at: string | null; locale: string | null } | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  useEffect(() => {
    prefetchModels();
    const warm = window.setTimeout(() => {
      void import('./components/Settings');
      void import('./components/Voice');
      void import('./components/Notifications');
    }, 1200);
    void supabase.auth.getSession().then(({ data }) => setEmail(data.session?.user.email ?? ''));
    void getProfile().then((p) => setProfile(p ? { display_name: p.display_name, onboarded_at: p.onboarded_at, locale: p.locale } : null))
      .catch(() => setProfile(null)).finally(() => setProfileLoaded(true));
    return () => clearTimeout(warm);
  }, []);
  useEffect(() => {
    const locale = (profile?.locale || Intl.DateTimeFormat().resolvedOptions().locale || 'en').slice(0, 16);
    document.documentElement.lang = locale.split('-')[0] || 'en';
  }, [profile?.locale]);
  useEffect(() => {
    const tick = () => { void tickJobs(); };
    tick();
    const onVis = () => { if (document.visibilityState === 'visible') tick(); };
    document.addEventListener('visibilitychange', onVis);
    const id = window.setInterval(tick, 5 * 60_000);
    return () => { document.removeEventListener('visibilitychange', onVis); window.clearInterval(id); };
  }, []);

  const [drawer, setDrawer] = useState(false);
  const [settings, setSettings] = useState<SettingsPage | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('google') !== 'connected') return;
    notify('Google is connected.');
    params.delete('google');
    const q = params.toString();
    history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`);
  }, [notify]);
  const [notifs, setNotifs] = useState(false);
  const [voice, setVoice] = useState(false);
  const [think, setThink] = useState(false);
  const [search, setSearch] = useState(false);
  const [filter, setFilter] = useState('');
  const [hits, setHits] = useState<Set<string>>(new Set());
  useEffect(() => {
    const q = filter.trim();
    if (q.length < 2) { setHits(new Set()); return; }
    const wait = window.setTimeout(() => {
      void Promise.resolve(supabase.from('messages').select('conversation_id').ilike('content', `%${q.replace(/[%_]/g, '')}%`).limit(80))
        .then(({ data }) => setHits(new Set((Array.isArray(data) ? data : []).map((r) => String(r.conversation_id)))))
        .catch(() => setHits(new Set()));
    }, 250);
    return () => clearTimeout(wait);
  }, [filter]);
  const [menu, setMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [reading, setReading] = useState<{ id: string; phase: 'loading' | 'playing' } | null>(null);
  const [offline, setOffline] = useState(typeof navigator.onLine === 'boolean' ? !navigator.onLine : false);
  useEffect(() => {
    const update = () => setOffline(typeof navigator.onLine === 'boolean' ? !navigator.onLine : false);
    addEventListener('online', update);
    addEventListener('offline', update);
    return () => { removeEventListener('online', update); removeEventListener('offline', update); };
  }, []);
  const [deciding, setDeciding] = useState('');

  const chats = Array.isArray(conversations.rows) ? conversations.rows : [];
  const noticeRows = Array.isArray(notifications.rows) ? notifications.rows : [];
  const approvalRows = Array.isArray(approvals.rows) ? approvals.rows : [];
  const pending = approvalRows.filter((item) => item.status === 'pending'
    && (item.tool_id !== 'save_memory' || !item.created_at || Date.parse(item.created_at) > Date.now() - 15 * 60_000));
  const workerApprovals = approvalRows.filter((item) => item.tool_id !== 'save_memory' && item.status !== 'pending');
  const expired = (item: Approval) => Boolean(item.expires_at && (!Number.isFinite(Date.parse(item.expires_at)) || Date.parse(item.expires_at) <= Date.now()));
  const requeueable = (item: Approval) => item.status === 'approved' && !expired(item)
    && (!item.worker_claimed_by || !item.worker_lease_until || !Number.isFinite(Date.parse(item.worker_lease_until)) || Date.parse(item.worker_lease_until) <= Date.now());
  const current = chats.find((c) => c.id === chat.conversationId);
  const name = 'Muxi';
  const unread = prefs.notificationsEnabled === false ? 0 : noticeRows.filter((n) => !n.read_at).length;

  const reader = useRef<AbortController | null>(null);
  const hush = useCallback(() => { reader.current?.abort(); reader.current = null; setReading(null); }, []);
  useEffect(() => hush, [hush]);
  const open = useCallback((id: string | null) => { hush(); setDrawer(false); setMenu(null); chat.open(id); }, [chat.open, hush]);
  const readingId = reading?.id;
  const { readingVoice, readingRate } = prefs;
  const speak = useCallback(async (m: Message) => {
    if (readingId === m.id) return hush();
    hush();
    const control = reader.current = new AbortController();
    setReading({ id: m.id, phase: 'loading' });
    try {
      await readAloud(spoken(m.content), { voice: readingVoice, rate: readingRate, signal: control.signal, onStart: () => setReading({ id: m.id, phase: 'playing' }) });
    } catch { notify('Muxi could not read this aloud. Check your connection and try again.'); }
    if (reader.current === control) hush();
  }, [hush, notify, readingId, readingRate, readingVoice]);

  const back = useRef<() => boolean>(() => false);
  back.current = () => {
    if (voice) setVoice(false);
    else if (notifs) setNotifs(false);
    else if (settings) setSettings(settings === 'hub' ? null : 'hub');
    else if (drawer) setDrawer(false);
    else if (chat.conversationId) open(null);
    else return false;
    return true;
  };
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const listener = Native.addListener('backButton', () => { if (!back.current()) void Native.minimizeApp(); });
    return () => { void listener.then((l) => l.remove()); };
  }, []);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const timer = window.setTimeout(() => document.addEventListener('click', close), 0);
    return () => { clearTimeout(timer); document.removeEventListener('click', close); };
  }, [menu]);

  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);
  const toEnd = () => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; };
  useEffect(() => { pinned.current = true; setAway(false); }, [chat.conversationId]);
  useEffect(() => { if (pinned.current) toEnd(); }, [chat.messages, pending]);

  const saveName = async (id: string, title: string) => {
    const next = title.trim().slice(0, 120);
    setRenaming(null);
    if (!next) return;
    try { ok(await supabase.from('conversations').update({ title: next }).eq('id', id).select()); await conversations.reload(); }
    catch { notify('That change could not be saved.'); }
  };
  const edit = async (work: () => PromiseLike<{ data: unknown; error: { message: string } | null }>) => {
    setMenu(null);
    try { ok(await work()); await conversations.reload(); } catch { notify('That change could not be saved.'); }
  };
  const remove = async (c: Conversation) => {
    if (!confirm(`Delete “${c.title}”? This cannot be undone.`)) return;
    if (chat.conversationId === c.id) { chat.stop(); open(null); }
    await edit(() => supabase.from('conversations').delete().eq('id', c.id).select());
  };
  const decide = async (a: Approval, approve: boolean) => {
    setDeciding(a.id);
    try { ok(await supabase.rpc('resolve_approval', { approval_id: a.id, approve })); } catch { notify('That could not be saved. Please try again.'); }
    await approvals.reload();
    setDeciding('');
  };
  const resume = async (a: Approval) => {
    setDeciding(a.id);
    try { ok(await supabase.rpc('resume_worker_approval', { approval_id: a.id })); }
    catch { notify('This request is still leased or has expired. Please try again shortly.'); }
    await approvals.reload();
    setDeciding('');
  };

  const shown = chats.filter((c) => (c.title || '').toLowerCase().includes(filter.trim().toLowerCase()) || hits.has(c.id));
  const empty = !chat.messages.length && !chat.loading;

  if (!profileLoaded) return <Splash ready={false} />;
  if (!profile?.onboarded_at && prefs.onboardingDone !== true) {
    return <Onboarding name={profile?.display_name ?? email.split('@')[0] ?? 'there'} onDone={() => { setProfile((p) => ({ display_name: p?.display_name ?? null, onboarded_at: new Date().toISOString(), locale: p?.locale ?? null })); setLocal((n) => ({ ...n, onboardingDone: true })); }} />;
  }

  return (
    <div className={drawer ? 'app menu-open' : 'app'}>
      <aside className={drawer ? 'drawer open' : 'drawer'} aria-label="Chat sessions">
        <div className="brand"><Logo size={26} /> Muxi</div>
        <button className="secondary" onClick={() => open(null)}><MessageCirclePlus /> New chat</button>
        <label className="search"><Search /><input type="search" aria-label="Search chats" placeholder="Search chats" value={filter} onChange={(e) => setFilter(e.target.value)} /></label>
        {!conversations.loaded ? <SkelChats /> : <ul className="chats">
          {shown.map((c) => (
            <li key={c.id} className={c.id === chat.conversationId ? 'on' : ''}>
              {renaming?.id === c.id
                ? <form className="add rename" onSubmit={(e) => { e.preventDefault(); void saveName(c.id, renaming.title); }}>
                    <input value={renaming.title} maxLength={120} autoFocus aria-label="Chat name" onChange={(e) => setRenaming({ id: c.id, title: e.target.value })} onBlur={() => void saveName(c.id, renaming.title)} />
                  </form>
                : <button className="main" aria-current={c.id === chat.conversationId} onClick={() => open(c.id)}>{c.pinned && <Pin />}<span>{c.title || 'New chat'}</span><small className="when">{ago(c.last_message_at)}</small></button>}
              <button className="icon" aria-label={`Options for ${c.title || 'New chat'}`} aria-expanded={menu === c.id} onClick={() => setMenu(menu === c.id ? null : c.id)}><MoreHorizontal /></button>
              {menu === c.id && <div className="menu">
                <button onClick={() => { setMenu(null); setRenaming({ id: c.id, title: c.title }); }}><Pencil /> Rename</button>
                <button onClick={() => void edit(() => supabase.from('conversations').update({ pinned: !c.pinned }).eq('id', c.id).select())}>{c.pinned ? <PinOff /> : <Pin />} {c.pinned ? 'Unpin' : 'Pin'}</button>
                <button className="danger" onClick={() => { setMenu(null); void remove(c); }}><Trash2 /> Delete</button>
              </div>}
            </li>
          ))}
          {!shown.length && <li className="empty">{filter ? 'No chats match.' : 'Your chats will appear here.'}</li>}
        </ul>}
      </aside>
      {drawer && <button className="scrim" aria-label="Close menu" onClick={() => { setDrawer(false); setMenu(null); }} />}

      <main>
        <header>
          <button className="icon burger" aria-label="Open menu" onClick={() => setDrawer(true)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M8 6h12M4 12h12M4 18h8" /></svg></button>
          <h1>
            {empty
              ? <span className="brand-pill"><Logo size={18} /> Muxi</span>
              : <span>{current?.title || 'New chat'}</span>}
          </h1>
          <button className="icon bell" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} onClick={() => { setDrawer(false); setNotifs(true); }}>
            <Bell />{unread > 0 && <span className="badge-count" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
          </button>
          <button className="icon" aria-label="Settings" onClick={() => { setDrawer(false); setSettings('hub'); }}><Gear /></button>
        </header>
        <div className="scroller" ref={scroller} onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          setAway(!pinned.current);
        }}>
          {chat.loading && !chat.messages.length ? <SkelMessages /> : empty ? <div className="hello" key={chat.viewKey}>
            <p className="hello-kicker">{greet(profile?.display_name)}</p>
            <h2>How can I help you today?</h2>
            <p className="hello-sub">Chat, draw, search, read files or talk — Muxi stays with you.</p>
            <div className="starters">
              {STARTERS.map((item) => (
                <button key={item.label} type="button" className="starter" disabled={offline || chat.busy} onClick={() => {
                  hush(); pinned.current = true;
                  if (item.search) setSearch(true);
                  void chat.send(item.text, [], { think, search: item.search || search, agentId: null, model: prefs.model ?? null });
                }}>{item.label}</button>
              ))}
            </div>
          </div> : (
            <div className="thread">
              {chat.hasOlder && <button className="text" onClick={() => { pinned.current = false; chat.loadOlder(); }}>Show earlier messages</button>}
              {chat.messages.map((m, i) => {
                const last = i === chat.messages.length - 1;
                return <MessageItem key={m.id} message={m} last={last && !chat.busy} status={last ? chat.status : ''} reading={reading?.id === m.id ? reading.phase : null} onRetry={() => void chat.retry({ think, search, model: prefs.model ?? null })} onSpeak={speak} />;
              })}
            </div>
          )}
          {(pending.length > 0 || workerApprovals.some((item) => item.status !== 'pending')) && (
            <div className="thread">
              {pending.map((a) => (
                <section className="approval" key={a.id} aria-label="Permission request">
                  <h3>{a.tool_id === 'save_memory' ? 'Remember this?' : expired(a) ? 'Approval expired' : 'Allow this operation?'}</h3><p>{a.summary}</p>
                  {a.tool_id !== 'save_memory' && expired(a) && <p>This request was not approved in time. Ask Muxi to retry if you still need it.</p>}
                  <div className="row">
                    {!(a.tool_id !== 'save_memory' && expired(a)) && <button className="primary" disabled={deciding === a.id} onClick={() => void decide(a, true)}>{a.tool_id === 'save_memory' ? 'Remember' : 'Allow once'}</button>}
                    <button className="text" disabled={deciding === a.id} onClick={() => void decide(a, false)}>{a.tool_id === 'save_memory' ? "Don't save" : 'Cancel'}</button>
                  </div>
                </section>
              ))}
              {workerApprovals.map((item) => (
                <section className="approval" key={item.id} aria-label={`Worker operation ${item.status}`}>
                  <h3>{item.status === 'approved' ? 'Approved for a worker' : `Worker operation ${item.status}`}</h3>
                  <p>{item.summary}</p>
                  <p>{item.status === 'approved'
                    ? expired(item) ? 'This approval expired before a worker completed it. Ask Muxi to retry.'
                      : requeueable(item) ? 'No active worker lease. Requeue this request for an available worker.'
                        : 'Waiting for the execution worker to finish.'
                    : item.result || `Worker operation ${item.status}.`}</p>
                  {requeueable(item) && <div className="row"><button className="secondary" disabled={deciding === item.id} onClick={() => void resume(item)}>Requeue worker request</button></div>}
                </section>
              ))}
            </div>
          )}
        </div>
        {away && !empty && <button className="to-end" aria-label="Go to newest message" onClick={toEnd}><ArrowDown /></button>}
        {offline && <p className="offline" role="status">You are offline. Reconnect to talk to Muxi.</p>}
        <Composer {...{ name, think, search, setThink, setSearch, notify }} busy={chat.busy} offline={offline} onStop={chat.stop}
          model={prefs.model ?? null} setModel={(model) => setPrefs({ model })}
          onVoice={() => { hush(); setVoice(true); }}
          onSend={(text, files) => { hush(); pinned.current = true; return chat.send(text, files, { think, search, agentId: null, model: prefs.model ?? null }); }} />
      </main>

      <Suspense fallback={<div className="settings-page" aria-busy="true" aria-label="Loading"><header><h1>Settings</h1></header><div className="settings-body"><SkelForm /></div></div>}>
        {settings && <Settings page={settings} onPage={setSettings} onClose={() => setSettings(null)} {...{ notify, prefs, setPrefs, email }}
          onChatsCleared={() => { chat.stop(); open(null); void conversations.reload(); }} />}
        {notifs && <Notifications onClose={() => setNotifs(false)} notify={notify} onSelect={(n) => {
          setNotifs(false);
          const id = n.data?.conversation_id;
          if (typeof id === 'string' && id) open(id);
        }} />}
        {voice && <Voice language={prefs.voiceLanguage ?? 'en'} voice={prefs.voice ?? 'Aoede'} conversationId={chat.conversationId}
          onTurn={(user, muxi) => chat.addSpoken(user, muxi, null)} onClose={() => setVoice(false)} />}
      </Suspense>
      {toast ? <div className="toast" role="status"><p>{toast}</p></div> : null}
    </div>
  );
}
