import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Capacitor } from '@capacitor/core';
import { Check, Pencil, Pin, PinOff, Plus, Square, Trash2, Volume2, X } from 'lucide-react';
import { clearMemories, deleteAccount, deleteAllChats, exportData, googleStart, googleStatus, ok, openFile, removeFile, savePrefs, userId } from '../lib/api';
import { DEFAULT_VOICE, READING_VOICES } from '../lib/config';
import { readAloud } from '../lib/speech';
import { supabase } from '../lib/supabase';
import type { Agent, Memory, Prefs, StoredFile, Task } from '../lib/types';
import { useTable } from '../lib/useTable';

export type PanelName = 'agents' | 'memory' | 'tasks' | 'files' | 'settings';
type Common = { notify: (t: string) => void };

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current!.showModal(); }, []);
  return (
    <dialog ref={ref} className="sheet" aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="sheet-body">
        <header><h2>{title}</h2><button className="icon" aria-label="Close" onClick={onClose}><X /></button></header>
        {children}
      </div>
    </dialog>
  );
}
const attempt = async (notify: Common['notify'], work: () => Promise<unknown>) => {
  try { await work(); return true; } catch (e) { notify(e instanceof Error ? e.message : 'That did not work. Please try again.'); return false; }
};
function AddLine({ label, onAdd }: { label: string; onAdd: (t: string) => Promise<boolean> }) {
  const [text, setText] = useState('');
  const submit = async (e: FormEvent) => { e.preventDefault(); if (text.trim() && await onAdd(text.trim())) setText(''); };
  return <form className="add" onSubmit={submit}><input value={text} maxLength={300} aria-label={label} placeholder={label} onChange={(e) => setText(e.target.value)} /><button className="icon" aria-label="Add" disabled={!text.trim()}><Plus /></button></form>;
}

function Tasks({ notify }: Common) {
  const { rows, loaded, reload } = useTable<Task>('tasks', () => supabase.from('tasks').select('id,title,status').order('created_at', { ascending: false }).limit(200));
  const change = (work: () => Promise<unknown>) => attempt(notify, async () => { await work(); await reload(); });
  const open = rows.filter((t) => t.status !== 'completed');
  const done = rows.filter((t) => t.status === 'completed');
  return <>
    <AddLine label="Add a task" onAdd={(title) => change(async () => ok(await supabase.from('tasks').insert({ user_id: await userId(), title }).select()))} />
    {loaded && !rows.length && <p className="empty">Nothing to do yet. You can also ask Muxi to add a task.</p>}
    <ul className="list">{[...open, ...done].map((t) => {
      const complete = t.status === 'completed';
      return <li key={t.id} className={complete ? 'done' : ''}>
        <button className="tick" role="checkbox" aria-checked={complete} aria-label={t.title} onClick={() => change(async () => ok(await supabase.from('tasks').update({ status: complete ? 'queued' : 'completed' }).eq('id', t.id).select()))}>{complete && <Check />}</button>
        <span className="main">{t.title}</span>
        <button className="icon" aria-label={`Delete ${t.title}`} onClick={() => change(async () => ok(await supabase.from('tasks').delete().eq('id', t.id).select()))}><Trash2 /></button>
      </li>;
    })}</ul>
  </>;
}

function Memories({ notify, prefs }: Common & { prefs: Prefs }) {
  const { rows, loaded, reload } = useTable<Memory>('memories', () => supabase.from('memories').select('id,content,memory_value,pinned').order('pinned', { ascending: false }).order('created_at', { ascending: false }));
  const change = (work: () => Promise<unknown>) => attempt(notify, async () => { await work(); await reload(); });
  return <>
    {prefs.memoryEnabled === false && <p className="note">Memory is turned off in Settings, so Muxi will not use these.</p>}
    <AddLine label="Something Muxi should remember" onAdd={(content) => change(async () => ok(await supabase.from('memories').insert({ user_id: await userId(), content, memory_value: content }).select()))} />
    {loaded && !rows.length && <p className="empty">Muxi has not saved anything about you.</p>}
    <ul className="list">{rows.map((m) => {
      const text = m.content || m.memory_value;
      return <li key={m.id}>
        <span className="main">{text}</span>
        <button className="icon" aria-label={m.pinned ? `Unpin ${text}` : `Pin ${text}`} onClick={() => change(async () => ok(await supabase.from('memories').update({ pinned: !m.pinned }).eq('id', m.id).select()))}>{m.pinned ? <PinOff /> : <Pin />}</button>
        <button className="icon" aria-label={`Forget ${text}`} onClick={() => change(async () => ok(await supabase.from('memories').delete().eq('id', m.id).select()))}><Trash2 /></button>
      </li>;
    })}</ul>
  </>;
}

function Files({ notify }: Common) {
  const { rows, loaded, reload } = useTable<StoredFile>('stored_files', () => supabase.from('stored_files').select('id,object_path,original_filename,content_type,file_size,created_at').order('created_at', { ascending: false }));
  const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
  const open = (f: StoredFile) => {
    // Opened before the request so the browser does not treat it as a pop-up.
    const native = Capacitor.isNativePlatform();
    const tab = native ? null : window.open('', '_blank');
    void attempt(notify, async () => {
      try { const url = await openFile(f.object_path); if (tab) tab.location.href = url; else if (native) window.open(url, '_blank'); else location.href = url; } catch (e) { tab?.close(); throw e; }
    });
  };
  return <>
    {loaded && !rows.length && <p className="empty">Files you attach to a chat are kept here.</p>}
    <ul className="list">{rows.map((f) => (
      <li key={f.id}>
        <button className="main link" onClick={() => open(f)}>{f.original_filename}<small>{size(f.file_size)}, {new Date(f.created_at).toLocaleDateString()}</small></button>
        <button className="icon" aria-label={`Delete ${f.original_filename}`} onClick={() => { if (confirm(`Delete ${f.original_filename}? Chats will no longer be able to read it.`)) void attempt(notify, async () => { await removeFile(f); await reload(); }); }}><Trash2 /></button>
      </li>
    ))}</ul>
  </>;
}

function Agents({ notify, agents, active, reload, onUse }: Common & { agents: Agent[]; active: Agent | undefined; reload: () => Promise<void>; onUse: (a: Agent) => void }) {
  const [edit, setEdit] = useState<Partial<Agent> | null>(null);
  if (edit) {
    const save = async (e: FormEvent) => {
      e.preventDefault();
      const values = { name: edit.name!.trim(), description: edit.description?.trim() ?? '', instructions: edit.instructions!.trim() };
      if (await attempt(notify, async () => {
        ok(edit.id ? await supabase.from('agents').update(values).eq('id', edit.id).select() : await supabase.from('agents').insert({ ...values, user_id: await userId() }).select());
        await reload();
      })) setEdit(null);
    };
    return <form className="fields" onSubmit={save}>
      <label>Name<input value={edit.name ?? ''} maxLength={60} required autoFocus onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
      <label>What it is for<input value={edit.description ?? ''} maxLength={160} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></label>
      <label>Instructions<textarea rows={7} value={edit.instructions ?? ''} maxLength={6000} required placeholder="How should this agent behave?" onChange={(e) => setEdit({ ...edit, instructions: e.target.value })} /></label>
      <div className="row"><button className="primary">Save agent</button><button type="button" className="text" onClick={() => setEdit(null)}>Cancel</button></div>
    </form>;
  }
  return <>
    <ul className="list">{agents.map((a) => (
      <li key={a.id}>
        <button className="main link" aria-current={a.id === active?.id} onClick={() => onUse(a)}>{a.name}<small>{a.description}</small></button>
        {a.id === active?.id && <Check className="current" aria-hidden="true" />}
        <button className="icon" aria-label={`Edit ${a.name}`} onClick={() => setEdit(a)}><Pencil /></button>
        {!a.is_default && <button className="icon" aria-label={`Delete ${a.name}`} onClick={() => { if (confirm(`Delete ${a.name}?`)) void attempt(notify, async () => { ok(await supabase.from('agents').delete().eq('id', a.id).select()); await reload(); }); }}><Trash2 /></button>}
      </li>
    ))}</ul>
    <button className="secondary" onClick={() => setEdit({})}><Plus /> New agent</button>
  </>;
}

const PERSONALITIES = { balanced: 'Balanced', focus: 'Short and direct', coach: 'Encouraging coach', creative: 'Creative', professional: 'Professional' };
const VOICES = ['Aoede', 'Kore', 'Puck', 'Charon'];

function Settings({ notify, prefs, setPrefs, email }: Common & { prefs: Prefs; setPrefs: (p: Prefs) => void; email: string }) {
  const [name, setName] = useState('');
  const [saved, setSaved] = useState('');
  const edited = useRef(false);
  const [typed, setTyped] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [google, setGoogle] = useState<{ connected: boolean; email?: string }>({ connected: false });
  const [connectingGoogle, setConnectingGoogle] = useState(false);
  useEffect(() => { void googleStatus().then((value) => setGoogle({ connected: value.connected, email: value.connection?.email })).catch(() => {}); }, []);
  const connectGoogle = async () => { setConnectingGoogle(true); try { const { url } = await googleStart(); window.location.assign(url); } catch { notify('Google connection could not be started.'); setConnectingGoogle(false); } };
  useEffect(() => {
    void (async () => {
      const { data } = await supabase.from('profiles').select('display_name').eq('user_id', await userId()).maybeSingle();
      // A slow reply must not wipe what the user has already typed.
      if (!edited.current) setName(data?.display_name ?? '');
      setSaved(data?.display_name ?? '');
    })().catch(() => {});
  }, []);
  const saveName = async () => {
    const next = name.trim();
    if (!edited.current || next === saved) return;
    if (await attempt(notify, async () => ok(await supabase.from('profiles').upsert({ user_id: await userId(), display_name: next || null }).select()))) setSaved(next);
  };
  const readingVoice = prefs.readingVoice ?? DEFAULT_VOICE;
  const [playing, setPlaying] = useState(false);
  const player = useRef<AbortController | null>(null);
  useEffect(() => () => player.current?.abort(), []);
  const sample = async () => {
    player.current?.abort();
    if (playing) return setPlaying(false);
    const control = player.current = new AbortController();
    setPlaying(true);
    await attempt(notify, () => readAloud("Hello, I'm Muxi. This is how I sound when I read an answer to you.", { voice: readingVoice, rate: prefs.readingRate, signal: control.signal }));
    if (player.current === control) setPlaying(false);
  };
  // Saved while typing, and at once if the sheet closes first.
  const latest = useRef(saveName);
  latest.current = saveName;
  useEffect(() => { const timer = setTimeout(() => void latest.current(), 600); return () => clearTimeout(timer); }, [name]);
  useEffect(() => () => void latest.current(), []);
  return <div className="fields">
    <label>Your name<input value={name} maxLength={100} autoComplete="name" onChange={(e) => { edited.current = true; setName(e.target.value); }} /></label>
    <label>How Muxi talks<select value={prefs.personality ?? 'balanced'} onChange={(e) => setPrefs({ personality: e.target.value })}>{Object.entries(PERSONALITIES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
    <label>Live voice<select value={prefs.voice ?? 'Aoede'} onChange={(e) => setPrefs({ voice: e.target.value })}>{VOICES.map((v) => <option key={v}>{v}</option>)}</select></label>
    <label>Reading voice<select value={readingVoice} onChange={(e) => setPrefs({ readingVoice: e.target.value })}>{Object.entries(READING_VOICES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
    <label>Reading speed<select value={prefs.readingRate ?? 1} onChange={(e) => setPrefs({ readingRate: Number(e.target.value) })}><option value={0.85}>Slower</option><option value={1}>Normal</option><option value={1.2}>Faster</option></select></label>
    <button className="secondary" onClick={() => void sample()}>{playing ? <Square /> : <Volume2 />} {playing ? 'Stop' : 'Hear this voice'}</button>
    <hr />
    <p className="note">Google integrations</p>
    <p className="note">{google.connected ? `Connected${google.email ? ` as ${google.email}` : ''}. Calendar, Gmail, Drive and Sheets are ready for Muxi.` : 'Connect Google to let Muxi read your calendar, Gmail, Drive and Sheets with your approval.'}</p>
    <button className="secondary" disabled={connectingGoogle} onClick={() => void connectGoogle()}>{connectingGoogle ? 'Opening Google…' : google.connected ? 'Reconnect Google' : 'Connect Google'}</button>
    <label className="switch">Use memory in chats<input type="checkbox" role="switch" checked={prefs.memoryEnabled !== false} onChange={(e) => setPrefs({ memoryEnabled: e.target.checked })} /></label>
    <hr />
    <p className="note">Your data</p>
    <button className="secondary" disabled={exporting} onClick={async () => { setExporting(true); if (await attempt(notify, exportData)) notify('Your data export was downloaded.'); setExporting(false); }}>{exporting ? 'Preparing export…' : 'Download my data'}</button>
    <button className="text danger" onClick={() => { if (confirm('Delete all chats and messages? This cannot be undone.')) void attempt(notify, deleteAllChats); }}>Delete all chats</button>
    <button className="text danger" onClick={() => { if (confirm('Clear every memory? This cannot be undone.')) void attempt(notify, clearMemories); }}>Clear all memories</button>
    <hr />
    <p className="note">Signed in as {email}</p>
    <button className="secondary" onClick={() => supabase.auth.signOut({ scope: 'local' })}>Sign out</button>
    {typed === null ? <button className="text danger" onClick={() => { setPassword(''); setTyped(''); }}>Delete account</button> : (
      <form className="danger-zone" onSubmit={async (e) => { e.preventDefault(); setDeleting(true); if (await attempt(notify, () => deleteAccount(password))) setTyped(null); setDeleting(false); }}>
        <label>This permanently deletes your chats, files and memory. Type DELETE and enter your password to confirm.
          <input value={typed} autoFocus autoCapitalize="characters" onChange={(e) => setTyped(e.target.value)} />
          <input type="password" autoComplete="current-password" aria-label="Password" placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <div className="row"><button className="primary danger" disabled={typed !== 'DELETE' || !password || deleting}>{deleting ? 'Deleting…' : 'Delete account'}</button><button type="button" className="text" onClick={() => { setTyped(null); setPassword(''); }}>Cancel</button></div>
      </form>
    )}
  </div>;
}

export default function Panels(props: Common & {
  name: PanelName; onClose: () => void; prefs: Prefs; setPrefs: (p: Prefs) => void; email: string;
  agents: Agent[]; active: Agent | undefined; reloadAgents: () => Promise<void>; onUse: (a: Agent) => void;
}) {
  const { name, onClose, notify, prefs, setPrefs, email, agents, active, reloadAgents, onUse } = props;
  const title = { agents: 'Agents', memory: 'Memory', tasks: 'Tasks', files: 'Files', settings: 'Settings' }[name];
  return <Sheet title={title} onClose={onClose}>
    {name === 'agents' && <Agents {...{ notify, agents, active, onUse }} reload={reloadAgents} />}
    {name === 'memory' && <Memories {...{ notify, prefs }} />}
    {name === 'tasks' && <Tasks notify={notify} />}
    {name === 'files' && <Files notify={notify} />}
    {name === 'settings' && <Settings {...{ notify, prefs, setPrefs, email }} />}
  </Sheet>;
}
