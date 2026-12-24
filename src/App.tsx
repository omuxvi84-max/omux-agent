import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as Native } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { ArrowDown, Bot, Brain, CheckSquare, Folder, MessageCirclePlus, MoreHorizontal, Pencil, Pin, PinOff, Search, Settings, Trash2 } from 'lucide-react';
import Composer from './components/Composer';
import Logo from './components/Logo';
import MessageItem from './components/MessageItem';
import Panels, { type PanelName } from './components/Panels';
import Voice from './components/Voice';
import { ok, savePrefs } from './lib/api';
import { readAloud, spoken } from './lib/speech';
import { supabase } from './lib/supabase';
import type { Agent, Approval, Conversation, Message, Prefs } from './lib/types';
import { useChat } from './lib/useChat';
import { useTable } from './lib/useTable';

const NAV: [PanelName, string, typeof Bot][] = [['agents', 'Agents', Bot], ['memory', 'Memory', Brain], ['tasks', 'Tasks', CheckSquare], ['files', 'Files', Folder], ['settings', 'Settings', Settings]];

export default function App() {
  const [toast, setToast] = useState('');
  const toastTimer = useRef(0);
  const toastBox = useRef<HTMLDivElement>(null);
  const notify = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 5000);
  }, []);

  // A popover sits in the top layer, so messages stay visible over open sheets.
  useEffect(() => { const box = toastBox.current!; box.hidePopover(); if (toast) box.showPopover(); }, [toast]);

  const chat = useChat(notify);
  const conversations = useTable<Conversation>('conversations', () => supabase.from('conversations').select('id,title,pinned,agent_id,last_message_at').order('pinned', { ascending: false }).order('last_message_at', { ascending: false }).limit(200));
  const agents = useTable<Agent>('agents', () => supabase.from('agents').select('id,name,description,instructions,is_default,icon').order('is_default', { ascending: false }).order('created_at'));
  const approvals = useTable<Approval>('approvals', () => supabase.from('approvals').select('id,summary,tool_id,status').eq('status', 'pending').eq('tool_id', 'save_memory').order('created_at'));
  const stored = useTable<{ tools: Prefs }>('preferences', () => supabase.from('preferences').select('tools'));

  const [local, setLocal] = useState<Prefs>({}); // applied at once, before the server answers
  const prefs = useMemo<Prefs>(() => ({ ...stored.rows[0]?.tools, ...local }), [stored.rows, local]);
  const setPrefs = useCallback((patch: Prefs) => {
    setLocal((now) => ({ ...now, ...patch }));
    savePrefs(patch).catch(() => notify('That setting could not be saved.'));
  }, [notify]);

  const [email, setEmail] = useState('');
  useEffect(() => { void supabase.auth.getSession().then(({ data }) => setEmail(data.session?.user.email ?? '')); }, []);
  const [drawer, setDrawer] = useState(false);
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [voice, setVoice] = useState(false);
  const [think, setThink] = useState(false);
  const [search, setSearch] = useState(false);
  const [filter, setFilter] = useState('');
  const [menu, setMenu] = useState<string | null>(null);
  const [reading, setReading] = useState<{ id: string; phase: 'loading' | 'playing' } | null>(null);
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    addEventListener('online', update);
    addEventListener('offline', update);
    return () => { removeEventListener('online', update); removeEventListener('offline', update); };
  }, []);
  const [deciding, setDeciding] = useState('');

  const current = conversations.rows.find((c) => c.id === chat.conversationId);
  const fallback = agents.rows.find((a) => a.id === prefs.activeAgentId) ?? agents.rows.find((a) => a.is_default);
  // An existing chat keeps the agent it started with.
  const agent = chat.conversationId ? agents.rows.find((a) => a.id === current?.agent_id) : fallback;
  const name = agent && !agent.is_default ? agent.name : 'Muxi';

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

  // Android back button: close whatever is on top, then leave.
  const back = useRef<() => boolean>(() => false);
  back.current = () => {
    if (voice) setVoice(false);
    else if (panel) setPanel(null);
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

  // Stay at the newest message unless the user has scrolled up to read.
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);
  const toEnd = () => { const el = scroller.current!; el.scrollTop = el.scrollHeight; };
  useEffect(() => { pinned.current = true; setAway(false); }, [chat.conversationId]);
  useEffect(() => { if (pinned.current) toEnd(); }, [chat.messages, approvals.rows]);

  const rename = async (c: Conversation) => {
    const title = prompt('Name this chat', c.title)?.trim();
    if (title) await edit(() => supabase.from('conversations').update({ title: title.slice(0, 120) }).eq('id', c.id).select());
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

  const shown = conversations.rows.filter((c) => c.title.toLowerCase().includes(filter.trim().toLowerCase()));
  const empty = !chat.messages.length && !chat.loading;

  return (
    <div className="app">
      <aside className={drawer ? 'drawer open' : 'drawer'} aria-label="Chats and tools">
        <div className="brand"><Logo size={26} /> Muxi</div>
        <button className="secondary" onClick={() => open(null)}><MessageCirclePlus /> New chat</button>
        <label className="search"><Search /><input type="search" aria-label="Search chats" placeholder="Search chats" value={filter} onChange={(e) => setFilter(e.target.value)} /></label>
        <ul className="chats">
          {shown.map((c) => (
            <li key={c.id} className={c.id === chat.conversationId ? 'on' : ''}>
              <button className="main" aria-current={c.id === chat.conversationId} onClick={() => open(c.id)}>{c.pinned && <Pin />}<span>{c.title}</span></button>
              <button className="icon" aria-label={`Options for ${c.title}`} aria-expanded={menu === c.id} onClick={() => setMenu(menu === c.id ? null : c.id)}><MoreHorizontal /></button>
              {menu === c.id && <div className="menu">
                <button onClick={() => void rename(c)}><Pencil /> Rename</button>
                <button onClick={() => void edit(() => supabase.from('conversations').update({ pinned: !c.pinned }).eq('id', c.id).select())}>{c.pinned ? <PinOff /> : <Pin />} {c.pinned ? 'Unpin' : 'Pin'}</button>
                <button className="danger" onClick={() => { setMenu(null); void remove(c); }}><Trash2 /> Delete</button>
              </div>}
            </li>
          ))}
          {conversations.loaded && !shown.length && <li className="empty">{filter ? 'No chats match.' : 'Your chats will appear here.'}</li>}
        </ul>
        <nav>{NAV.map(([id, label, Icon]) => <button key={id} onClick={() => { setDrawer(false); setPanel(id); }}><Icon /> {label}</button>)}</nav>
      </aside>
      {drawer && <button className="scrim" aria-label="Close menu" onClick={() => setDrawer(false)} />}

      <main>
        <header>
          <button className="icon burger" aria-label="Open menu" onClick={() => setDrawer(true)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M8 6h12M4 12h12M4 18h8" /></svg></button>
          <h1>{current?.title ?? 'New chat'}</h1>
          <button className="icon" aria-label="New chat" onClick={() => open(null)}><MessageCirclePlus /></button>
        </header>
        <div className="scroller" ref={scroller} onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          setAway(!pinned.current);
        }}>
          {empty ? <div className="hello" key={chat.viewKey}><Logo size={46} /><h2>How can I help you today?</h2></div> : (
            <div className="thread">
              {chat.hasOlder && <button className="text" onClick={() => { pinned.current = false; chat.loadOlder(); }}>Show earlier messages</button>}
              {chat.loading && <p className="working">Loading</p>}
              {chat.messages.map((m, i) => {
                const last = i === chat.messages.length - 1;
                return <MessageItem key={m.id} message={m} last={last && !chat.busy} status={last ? chat.status : ''} reading={reading?.id === m.id ? reading.phase : null} onRetry={() => void chat.retry({ think, search })} onSpeak={speak} />;
              })}
              {!chat.busy && approvals.rows.map((a) => (
                <section className="approval" key={a.id} aria-label="Permission request">
                  <h3>Remember this?</h3><p>{a.summary}</p>
                  <div className="row"><button className="primary" disabled={deciding === a.id} onClick={() => void decide(a, true)}>Remember</button><button className="text" disabled={deciding === a.id} onClick={() => void decide(a, false)}>Don't save</button></div>
                </section>
              ))}
            </div>
          )}
        </div>
        {away && !empty && <button className="to-end" aria-label="Go to newest message" onClick={toEnd}><ArrowDown /></button>}
        {offline && <p className="offline" role="status">You are offline. Reconnect to talk to Muxi.</p>}
        <Composer {...{ name, think, search, setThink, setSearch, notify }} busy={chat.busy} onStop={chat.stop}
          onVoice={() => { hush(); setVoice(true); }}
          onSend={(text, files) => { hush(); pinned.current = true; return chat.send(text, files, { think, search, agentId: fallback?.id ?? null }); }} />
      </main>

      {panel && <Panels name={panel} onClose={() => setPanel(null)} {...{ notify, prefs, setPrefs, email }} agents={agents.rows} active={fallback} reloadAgents={agents.reload}
        onUse={(a) => { setPrefs({ activeAgentId: a.id }); setPanel(null); open(null); }} />}
      {voice && <Voice language={prefs.voiceLanguage ?? 'en'} setLanguage={(voiceLanguage) => setPrefs({ voiceLanguage })} conversationId={chat.conversationId} agentId={agent?.id ?? null}
        onTurn={(user, muxi) => chat.addSpoken(user, muxi, agent?.id ?? null)} onClose={() => setVoice(false)} />}
      <div className="toast" role="status" popover="manual" ref={toastBox}>{toast && <p>{toast}</p>}</div>
    </div>
  );
}
