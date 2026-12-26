import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  ArrowLeft, Brain, Check, Cloud, Cpu, FileText, Info, ListChecks, Palette, Pencil, Pin, PinOff,
  Plus, Search, Shield, Sparkles, Square, Trash2, User, Volume2, X, LifeBuoy, Bot, LogOut, Download, Camera,
} from 'lucide-react';
import {
  clearMemories, deleteAccount, deleteAllChats, exportData, FILE_ACCEPT, googleDisconnect, googleStart, googleStatus, listModels, ok, openFile, removeAvatar,
  removeFile, savePrefs, saveProfile, upload, uploadAvatar, userId, getProfile,
} from '../lib/api';
import { DEFAULT_VOICE, READING_VOICES } from '../lib/config';
import { LIVE_VOICES, MOODS, PERSONALITIES, THEMES } from '../lib/style';
import { readAloud } from '../lib/speech';
import { supabase } from '../lib/supabase';
import type { Agent, Appearance, Memory, ModelProvider, Prefs, Profile, StoredFile, Task } from '../lib/types';
import { friendlyAuthError, passwordStrength, validUsername } from '../lib/validation';
import { useTable } from '../lib/useTable';
import Support from './Support';
import { SkelAccount, SkelCards, SkelForm, SkelList } from './Skeleton';

export type SettingsPage =
  | 'hub' | 'profile' | 'voice' | 'personality' | 'appearance' | 'integrations'
  | 'about' | 'privacy' | 'support' | 'memory' | 'tasks' | 'files' | 'agents' | 'models';

type Common = { notify: (t: string) => void };
type Props = Common & {
  page: SettingsPage; onPage: (p: SettingsPage) => void; onClose: () => void;
  prefs: Prefs; setPrefs: (p: Prefs) => void; email: string;
  agents: Agent[]; agentsLoaded: boolean; active: Agent | undefined; reloadAgents: () => Promise<void>; onUse: (a: Agent) => void;
  onChatsCleared: () => void;
};

const attempt = async (notify: Common['notify'], work: () => Promise<unknown>) => {
  try { await work(); return true; } catch (e) { notify(e instanceof Error ? e.message : 'That did not work. Please try again.'); return false; }
};

function AddLine({ label, onAdd }: { label: string; onAdd: (t: string) => Promise<boolean> }) {
  const [text, setText] = useState('');
  const submit = async (e: FormEvent) => { e.preventDefault(); if (text.trim() && await onAdd(text.trim())) setText(''); };
  return <form className="add" onSubmit={submit}><input value={text} maxLength={300} aria-label={label} placeholder={label} onChange={(e) => setText(e.target.value)} /><button className="icon" aria-label="Add" disabled={!text.trim()}><Plus /></button></form>;
}

/* ---------- Hub ---------- */

const GROUPS: { title: string; items: { id: SettingsPage; label: string; hint: string; icon: typeof User }[] }[] = [
  {
    title: 'Account',
    items: [
      { id: 'profile', label: 'Profile', hint: 'Name, username, photo and bio', icon: User },
      { id: 'privacy', label: 'Privacy', hint: 'Data, memory and account controls', icon: Shield },
    ],
  },
  {
    title: 'Features',
    items: [
      { id: 'personality', label: 'Personality', hint: 'Tone, mood and memory', icon: Sparkles },
      { id: 'voice', label: 'Voice', hint: 'Live voice, reading voice and speed', icon: Volume2 },
      { id: 'models', label: 'Models', hint: 'Choose which AI model Muxi uses', icon: Cpu },
      { id: 'appearance', label: 'Appearance', hint: 'Theme, accent and text size', icon: Palette },
      { id: 'agents', label: 'Agents', hint: 'Custom roles and instructions', icon: Bot },
      { id: 'memory', label: 'Memory', hint: 'What Muxi remembers about you', icon: Brain },
      { id: 'tasks', label: 'Tasks', hint: 'Your to-do list', icon: ListChecks },
      { id: 'files', label: 'Files', hint: 'Files you have shared', icon: FileText },
    ],
  },
  {
    title: 'Connections & help',
    items: [
      { id: 'integrations', label: 'Integrations', hint: 'Google Calendar, Gmail, Drive, Sheets', icon: Cloud },
      { id: 'support', label: 'Support & Services', hint: 'Get help, report a problem, services', icon: LifeBuoy },
      { id: 'about', label: 'About', hint: 'Version, capabilities and legal', icon: Info },
    ],
  },
];

function Hub({ onPage, email, onClose }: Common & { onPage: (p: SettingsPage) => void; email: string; onClose: () => void }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { void getProfile().then(setProfile).catch(() => {}).finally(() => setLoaded(true)); }, []);
  return (
    <div className="settings-hub">
      {!loaded ? <SkelAccount /> : <div className="settings-account">
        <div className="avatar">{profile?.avatar_url ? <img src={profile.avatar_url} alt="" /> : <User />}</div>
        <div>
          <strong>{profile?.display_name || email || 'Signed in'}</strong>
          <small>{profile?.username ? `@${profile.username}` : email || 'Muxi account'}</small>
        </div>
      </div>}
      {GROUPS.map((group) => (
        <section key={group.title} className="settings-group">
          <h3>{group.title}</h3>
          <div className={group.title === 'Features' ? 'feature-grid' : 'settings-list'}>
            {group.items.map(({ id, label, hint, icon: Icon }) => (
              <button key={id} type="button" className="settings-row" onClick={() => onPage(id)}>
                <span className="settings-icon"><Icon /></span>
                <span className="settings-text"><strong>{label}</strong><small>{hint}</small></span>
              </button>
            ))}
          </div>
        </section>
      ))}
      <button className="secondary" onClick={onClose}>Done</button>
      <button className="text" onClick={() => void supabase.auth.signOut({ scope: 'local' })}><LogOut /> Sign out</button>
    </div>
  );
}

/* ---------- Profile ---------- */

const TIMEZONES: string[] = (() => {
  try {
    if (typeof Intl !== 'undefined' && 'supportedValuesOf' in Intl) {
      return (Intl as typeof Intl & { supportedValuesOf: (k: 'timeZone') => string[] }).supportedValuesOf('timeZone');
    }
  } catch { /* older engines list a different set of keys */ }
  return ['Africa/Blantyre', 'Africa/Johannesburg', 'UTC', 'Europe/London', 'America/New_York'];
})();

function ProfilePage({ notify }: Common) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [bio, setBio] = useState('');
  const [timezone, setTimezone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void getProfile().then((p) => {
      setProfile(p);
      setName(p?.display_name ?? '');
      setUsername(p?.username ?? '');
      setBio(p?.bio ?? '');
      setTimezone(p?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    }).catch(() => {}).finally(() => setLoaded(true));
  }, []);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (username.trim() && !validUsername(username.trim().toLowerCase())) {
      notify('Username: 3-30 characters, letters, numbers and underscores.');
      return;
    }
    setSaving(true);
    if (await attempt(notify, async () => {
      const next = await saveProfile({ display_name: name, username, bio, timezone });
      setProfile(next);
    })) notify('Profile saved.');
    setSaving(false);
  };

  const pickAvatar = async (file: File) => {
    setUploading(true);
    if (await attempt(notify, async () => {
      const url = await uploadAvatar(file);
      const next = await saveProfile({ avatar_url: url });
      setProfile(next);
    })) notify('Photo updated.');
    setUploading(false);
  };

  if (!loaded) return <SkelForm label="Loading profile" />;

  return (
    <form className="fields" onSubmit={save}>
      <div className="avatar-edit">
        <div className="avatar big">{profile?.avatar_url ? <img src={profile.avatar_url} alt="Your profile photo" /> : <User />}</div>
        <div className="row">
          <button type="button" className="secondary" disabled={uploading} onClick={() => picker.current?.click()}>
            <Camera /> {uploading ? 'Uploading…' : 'Change photo'}
          </button>
          {profile?.avatar_url && (
            <button type="button" className="text danger" onClick={() => void attempt(notify, async () => setProfile(await removeAvatar()))}>Remove</button>
          )}
        </div>
        <input ref={picker} type="file" hidden accept="image/jpeg,image/png,image/webp"
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pickAvatar(f); }} />
      </div>
      <label htmlFor="profile-name">Display name<input id="profile-name" value={name} maxLength={100} autoComplete="name" onChange={(e) => setName(e.target.value)} /></label>
      <label htmlFor="profile-username">Username<input id="profile-username" value={username} maxLength={30} autoComplete="username" placeholder="yourname" onChange={(e) => setUsername(e.target.value.toLowerCase())} /></label>
      <label htmlFor="profile-bio">Bio<textarea id="profile-bio" rows={3} maxLength={500} value={bio} placeholder="A little about you" onChange={(e) => setBio(e.target.value)} /></label>
      <label htmlFor="profile-timezone">Time zone
        <select id="profile-timezone" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
          {(TIMEZONES.includes(timezone) ? TIMEZONES : [timezone, ...TIMEZONES]).map((z) => (
            <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>
          ))}
        </select>
      </label>
      <button className="primary" disabled={saving}>{saving ? 'Saving…' : 'Save profile'}</button>
    </form>
  );
}

/* ---------- Voice ---------- */

function VoicePage({ notify, prefs, setPrefs }: Common & { prefs: Prefs; setPrefs: (p: Prefs) => void }) {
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
  return (
    <div className="fields">
      <div className="choice-grid" role="radiogroup" aria-label="Live voice">
        {LIVE_VOICES.map((id) => (
          <button key={id} type="button" role="radio" aria-checked={(prefs.voice ?? 'Aoede') === id}
            className={(prefs.voice ?? 'Aoede') === id ? 'choice on' : 'choice'} onClick={() => setPrefs({ voice: id })}>
            <strong>{id}</strong><small>Live conversation</small>
            {(prefs.voice ?? 'Aoede') === id && <Check className="choice-tick" />}
          </button>
        ))}
      </div>
      <label htmlFor="voice-language">Live language<select id="voice-language" value={prefs.voiceLanguage ?? 'en'} onChange={(e) => setPrefs({ voiceLanguage: e.target.value as 'en' | 'ny' })}><option value="en">English</option><option value="ny">Chichewa</option></select></label>
      <label htmlFor="voice-reading">Reading voice<select id="voice-reading" value={readingVoice} onChange={(e) => setPrefs({ readingVoice: e.target.value })}>{Object.entries(READING_VOICES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
      <label htmlFor="voice-speed">Reading speed<select id="voice-speed" value={prefs.readingRate ?? 1} onChange={(e) => setPrefs({ readingRate: Number(e.target.value) })}><option value={0.85}>Slower</option><option value={1}>Normal</option><option value={1.2}>Faster</option></select></label>
      <button type="button" className="secondary" onClick={() => void sample()}>{playing ? <Square /> : <Volume2 />} {playing ? 'Stop' : 'Hear this voice'}</button>
      <p className="note">Live voice uses your microphone and can be interrupted at any time. Reading voice reads answers aloud from the chat.</p>
    </div>
  );
}

/* ---------- Models ---------- */

function ModelsPage({ notify, prefs, setPrefs }: Common & { prefs: Prefs; setPrefs: (p: Prefs) => void }) {
  const [providers, setProviders] = useState<ModelProvider[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState('');
  const selected = prefs.model;
  useEffect(() => {
    void listModels().then((data) => setProviders(Array.isArray(data?.providers) ? data.providers : [])).catch(() => notify('Models could not be loaded. Check your connection.'))
      .finally(() => setLoaded(true));
  }, [notify]);
  const pick = (provider: string, id: string) => setPrefs({ model: { provider, id } });
  const auto = !selected?.provider || !selected?.id;
  const q = query.trim().toLowerCase();
  const shown = providers.map((p) => ({
    ...p,
    models: (Array.isArray(p.models) ? p.models : []).filter((m) => !q || m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q) || p.label.toLowerCase().includes(q)),
  })).filter((p) => p.models.length || (!q && (p.configured || p.models.length)));
  const total = shown.reduce((n, p) => n + p.models.length, 0);
  return (
    <div className="fields">
      <p className="note">Muxi pings every provider and lists only models that answer. Auto uses the fastest working one, and falls back if your pick is busy.</p>
      <button type="button" role="radio" aria-checked={auto} className={auto ? 'choice on' : 'choice'} onClick={() => setPrefs({ model: null })}>
        <strong>Auto</strong><small>Route across every working provider</small>
        {auto && <Check className="choice-tick" />}
      </button>
      {!loaded ? <SkelCards n={6} label="Checking models" /> : (
        <>
          <div className="search"><Search /><input type="search" aria-label="Search models" placeholder="Search models" value={query} onChange={(e) => setQuery(e.target.value)} /></div>
          <p className="note">{total ? `${total} working model${total === 1 ? '' : 's'}` : 'No models are reachable right now.'}</p>
          {shown.map((p) => (
            <section key={p.id} className="settings-group">
              <h3>{p.label}{!p.configured ? ' · not configured' : p.reachable ? ` · ${p.models.length}` : ' · unreachable'}</h3>
              <div className="choice-grid">
                {p.models.map((m) => {
                  const on = selected?.provider === p.id && selected?.id === m.id;
                  return (
                    <button key={m.id} type="button" role="radio" aria-checked={on} disabled={!p.configured}
                      className={on ? 'choice on' : 'choice'} onClick={() => pick(p.id, m.id)}>
                      <strong>{m.label}</strong>
                      <small>{[m.free ? 'Free' : null, m.think ? 'DeepThink' : null, m.verified ? 'Verified' : 'Listed'].filter(Boolean).join(' · ')}</small>
                      {on && <Check className="choice-tick" />}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </>
      )}
    </div>
  );
}

/* ---------- Personality ---------- */

function PersonalityPage({ prefs, setPrefs }: Common & { prefs: Prefs; setPrefs: (p: Prefs) => void }) {
  return (
    <div className="fields">
      <section className="settings-group">
        <h3>Personality</h3>
        <div className="choice-grid" role="radiogroup" aria-label="Personality">
          {PERSONALITIES.map(([id, label, hint]) => (
            <button key={id} type="button" role="radio" aria-checked={(prefs.personality ?? 'balanced') === id}
              className={(prefs.personality ?? 'balanced') === id ? 'choice on' : 'choice'} onClick={() => setPrefs({ personality: id })}>
              <strong>{label}</strong><small>{hint}</small>
              {(prefs.personality ?? 'balanced') === id && <Check className="choice-tick" />}
            </button>
          ))}
        </div>
      </section>
      <section className="settings-group">
        <h3>Mood</h3>
        <div className="choice-grid" role="radiogroup" aria-label="Mood">
          {MOODS.map(([id, label, hint]) => (
            <button key={id} type="button" role="radio" aria-checked={(prefs.mood ?? 'steady') === id}
              className={(prefs.mood ?? 'steady') === id ? 'choice on' : 'choice'} onClick={() => setPrefs({ mood: id })}>
              <strong>{label}</strong><small>{hint}</small>
              {(prefs.mood ?? 'steady') === id && <Check className="choice-tick" />}
            </button>
          ))}
        </div>
      </section>
      <label className="switch">Use memory in chats
        <input type="checkbox" role="switch" checked={prefs.memoryEnabled !== false} onChange={(e) => setPrefs({ memoryEnabled: e.target.checked })} />
      </label>
      <p className="note">Personality and mood change how Muxi writes and speaks. You can also ask Muxi to switch them. Memory lets Muxi recall facts you asked it to remember.</p>
    </div>
  );
}

/* ---------- Appearance ---------- */

const ACCENTS: [Appearance['accent'] & string, string][] = [
  ['indigo', 'Indigo'], ['violet', 'Violet'], ['teal', 'Teal'], ['rose', 'Rose'],
];

function AppearancePage({ prefs, setPrefs }: Common & { prefs: Prefs; setPrefs: (p: Prefs) => void }) {
  const look = prefs.appearance ?? {};
  const patch = (next: Partial<Appearance>) => setPrefs({ appearance: { ...look, ...next } });
  return (
    <div className="fields">
      <div className="choice-grid" role="radiogroup" aria-label="Theme">
        {THEMES.map(([id, label, hint]) => (
          <button key={id} type="button" role="radio" aria-checked={(look.theme ?? 'midnight') === id}
            className={(look.theme ?? 'midnight') === id ? 'choice on' : 'choice'} onClick={() => patch({ theme: id as Appearance['theme'] })}>
            <span className={`swatch theme-${id}`} aria-hidden="true" />
            <strong>{label}</strong><small>{hint}</small>
            {(look.theme ?? 'midnight') === id && <Check className="choice-tick" />}
          </button>
        ))}
      </div>
      <div className="field">Accent colour
        <div className="accent-row" role="radiogroup" aria-label="Accent colour">
          {ACCENTS.map(([id, label]) => (
            <button key={id} type="button" role="radio" aria-checked={(look.accent ?? 'indigo') === id} aria-label={label}
              className={`accent accent-${id}${(look.accent ?? 'indigo') === id ? ' on' : ''}`} onClick={() => patch({ accent: id })}>
              {(look.accent ?? 'indigo') === id && <Check />}
            </button>
          ))}
        </div>
      </div>
      <label htmlFor="appearance-size">Text size
        <select id="appearance-size" value={look.fontScale ?? 1} onChange={(e) => patch({ fontScale: Number(e.target.value) })}>
          <option value={0.9}>Compact</option><option value={1}>Default</option><option value={1.1}>Large</option><option value={1.2}>Extra large</option>
        </select>
      </label>
      <label className="switch">Reduce motion
        <input type="checkbox" role="switch" checked={Boolean(look.reduceMotion)} onChange={(e) => patch({ reduceMotion: e.target.checked })} />
      </label>
    </div>
  );
}

/* ---------- Integrations ---------- */

function IntegrationsPage({ notify }: Common) {
  const [google, setGoogle] = useState<{ connected: boolean; email?: string }>({ connected: false });
  const [loaded, setLoaded] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void googleStatus().then((v) => setGoogle({ connected: v.connected, email: v.connection?.email })).catch(() => {}).finally(() => setLoaded(true)); }, []);
  const connect = async () => {
    setConnecting(true);
    try {
      const { url } = await googleStart();
      if (typeof url !== 'string' || !url.startsWith('https://')) throw new Error('bad url');
      window.location.assign(url);
    } catch { notify('Google connection could not be started.'); setConnecting(false); }
  };
  const disconnect = async () => {
    if (!confirm('Disconnect Google from Muxi?')) return;
    setBusy(true);
    if (await attempt(notify, googleDisconnect)) {
      setGoogle({ connected: false });
      notify('Google was disconnected.');
    }
    setBusy(false);
  };
  if (!loaded) return <SkelCards n={2} label="Loading integrations" />;
  return (
    <div className="fields">
      <div className="integration-card">
        <div className="integration-head"><span className="settings-icon"><Cloud /></span><div><strong>Google</strong><small>Calendar, Gmail, Drive and Sheets</small></div></div>
        <p className="note">{google.connected ? `Connected${google.email ? ` as ${google.email}` : ''}. Muxi can read these when you ask in chat.` : 'Connect Google to let Muxi read your calendar, Gmail, Drive and Sheets when you ask.'}</p>
        <div className="row">
          <button className="secondary" disabled={connecting} onClick={() => void connect()}>{connecting ? 'Opening Google…' : google.connected ? 'Reconnect Google' : 'Connect Google'}</button>
          {google.connected && <button type="button" className="text danger" disabled={busy} onClick={() => void disconnect()}>Disconnect</button>}
        </div>
      </div>
      <div className="integration-card">
        <div className="integration-head"><span className="settings-icon"><Sparkles /></span><div><strong>Built in</strong><small>Always on for your account</small></div></div>
        <p className="note">Web search, YouTube, file reading, image generation, threat lookup for public hosts, live voice and read-aloud. No extra connection needed.</p>
      </div>
      <p className="note">Muxi only reads what you approve. Tokens are stored encrypted on the server and never sent to the app.</p>
    </div>
  );
}

/* ---------- About ---------- */

function AboutPage() {
  return (
    <div className="fields about">
      <div className="about-hero">
        <div className="about-mark"><Sparkles /></div>
        <h2>Muxi</h2>
        <p>Version 1.0.0</p>
      </div>
      <p className="note">Muxi is a personal AI assistant by Omux VI. It thinks ahead, decides, learns from what you approve, chats, searches the web, finds videos, reads files and talks with you by voice.</p>
      <h3 className="section-title">Features</h3>
      <ul className="feature-grid about-list">
        <li><strong>Chat</strong><span>Streaming answers with sources, charts, images and file reading</span></li>
        <li><strong>Images</strong><span>Muxi draws pictures when you ask, stored privately in your files</span></li>
        <li><strong>Voice</strong><span>Live conversation you can interrupt and change voice mid-call</span></li>
        <li><strong>Mood</strong><span>Steady, calm, focused, warm, serious or bright — fully wired</span></li>
        <li><strong>Themes</strong><span>Midnight, Aurora, Dawn, Light, Neumorph and Glass</span></li>
        <li><strong>Models</strong><span>Pick Auto or a working model from every connected provider</span></li>
        <li><strong>Tools</strong><span>Search, YouTube, pages, tasks, memory, threat lookup, Google, style changes</span></li>
        <li><strong>Privacy</strong><span>Your data stays in your account and can be exported or deleted</span></li>
      </ul>
      <p className="note">Muxi is by Omux VI.</p>
    </div>
  );
}

/* ---------- Privacy ---------- */

function PrivacyPage({ notify, email, prefs, setPrefs, onChatsCleared }: Common & { email: string; prefs: Prefs; setPrefs: (p: Prefs) => void; onChatsCleared: () => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [newPw, setNewPw] = useState('');
  const [again, setAgain] = useState('');
  const [changing, setChanging] = useState(false);
  const strength = passwordStrength(newPw);
  return (
    <div className="fields">
      <p className="note">Your chats, files and memories are private to your account. You can take them with you or remove them at any time.</p>
      <label className="switch">In-app notifications
        <input type="checkbox" role="switch" checked={prefs.notificationsEnabled !== false} onChange={(e) => setPrefs({ notificationsEnabled: e.target.checked })} />
      </label>
      <button className="secondary" disabled={exporting} onClick={async () => {
        setExporting(true);
        if (await attempt(notify, exportData)) notify('Your data export is ready.');
        setExporting(false);
      }}><Download /> {exporting ? 'Preparing export…' : 'Download my data'}</button>
      <button className="text danger" onClick={() => { if (confirm('Delete all chats and messages? This cannot be undone.')) void attempt(notify, async () => { await deleteAllChats(); onChatsCleared(); }); }}>Delete all chats</button>
      <button className="text danger" onClick={() => { if (confirm('Clear every memory? This cannot be undone.')) void attempt(notify, clearMemories); }}>Clear all memories</button>
      <hr />
      <p className="note">Signed in as {email}</p>
      <form className="fields" onSubmit={async (e) => {
        e.preventDefault();
        if (newPw.length < 8) return notify('Use at least 8 characters for your password.');
        if (newPw !== again) return notify('The two passwords do not match.');
        setChanging(true);
        try {
          const { error } = await supabase.auth.updateUser({ password: newPw });
          if (error) return notify(friendlyAuthError(error.message));
          setNewPw(''); setAgain('');
          notify('Password updated.');
        } catch (err) {
          notify(err instanceof Error ? friendlyAuthError(err.message) : 'Password could not be updated. Please try again.');
        } finally {
          setChanging(false);
        }
      }}>
        <label htmlFor="privacy-new-password">New password<input id="privacy-new-password" type="password" autoComplete="new-password" minLength={8} value={newPw} onChange={(e) => setNewPw(e.target.value)} /></label>
        {newPw && <p className="note">Strength: {strength.label}</p>}
        <label htmlFor="privacy-confirm-password">Confirm new password<input id="privacy-confirm-password" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></label>
        <button className="secondary" disabled={changing || !newPw || !again}>{changing ? 'Saving…' : 'Change password'}</button>
      </form>
      <button className="secondary" onClick={() => supabase.auth.signOut({ scope: 'local' })}><LogOut /> Sign out</button>
      {typed === null ? <button className="text danger" onClick={() => { setPassword(''); setTyped(''); }}>Delete account</button> : (
        <form className="danger-zone" onSubmit={async (e) => {
          e.preventDefault(); setDeleting(true);
          if (await attempt(notify, () => deleteAccount(password))) setTyped(null);
          setDeleting(false);
        }}>
          <label htmlFor="delete-confirm">This permanently deletes your chats, files and memory. Type DELETE and enter your password to confirm.
            <input id="delete-confirm" value={typed} autoFocus autoCapitalize="characters" aria-label="Type DELETE to confirm" onChange={(e) => setTyped(e.target.value)} />
            <input id="delete-password" type="password" autoComplete="current-password" aria-label="Password" placeholder="Your password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <div className="row"><button className="primary danger" disabled={typed !== 'DELETE' || !password || deleting}>{deleting ? 'Deleting…' : 'Delete account'}</button><button type="button" className="text" onClick={() => { setTyped(null); setPassword(''); }}>Cancel</button></div>
        </form>
      )}
    </div>
  );
}

/* ---------- Memory / Tasks / Files / Agents ---------- */

function MemoryPage({ notify, prefs }: Common & { prefs: Prefs }) {
  const { rows, loaded, reload } = useTable<Memory>('memories', () => supabase.from('memories').select('id,content,memory_value,pinned').order('pinned', { ascending: false }).order('created_at', { ascending: false }));
  const [editId, setEditId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const change = (work: () => Promise<unknown>) => attempt(notify, async () => { await work(); await reload(); });
  return <>
    {prefs.memoryEnabled === false && <p className="note">Memory is turned off in Personality, so Muxi will not use these.</p>}
    <AddLine label="Something Muxi should remember" onAdd={(content) => change(async () => ok(await supabase.from('memories').insert({ user_id: await userId(), content, memory_value: content }).select()))} />
    {!loaded && <SkelList rows={4} label="Loading memories" />}
    {loaded && !rows.length && <p className="empty">Muxi has not saved anything about you.</p>}
    <ul className="list">{rows.map((m) => {
      const text = m.content || m.memory_value;
      if (editId === m.id) {
        return <li key={m.id}>
          <form className="add" onSubmit={(e) => {
            e.preventDefault();
            const next = draft.trim();
            if (!next) return;
            void change(async () => {
              ok(await supabase.from('memories').update({ content: next, memory_value: next }).eq('id', m.id).select());
              setEditId(null);
            });
          }}>
            <input value={draft} maxLength={300} autoFocus aria-label="Edit memory" onChange={(e) => setDraft(e.target.value)} />
            <button className="icon" aria-label="Save memory"><Check /></button>
          </form>
        </li>;
      }
      return <li key={m.id}>
        <span className="main">{text}</span>
        <button className="icon" aria-label={`Edit ${text}`} onClick={() => { setEditId(m.id); setDraft(text); }}><Pencil /></button>
        <button className="icon" aria-label={m.pinned ? `Unpin ${text}` : `Pin ${text}`} onClick={() => change(async () => ok(await supabase.from('memories').update({ pinned: !m.pinned }).eq('id', m.id).select()))}>{m.pinned ? <PinOff /> : <Pin />}</button>
        <button className="icon" aria-label={`Forget ${text}`} onClick={() => change(async () => ok(await supabase.from('memories').delete().eq('id', m.id).select()))}><Trash2 /></button>
      </li>;
    })}</ul>
  </>;
}

function TasksPage({ notify }: Common) {
  const { rows, loaded, reload } = useTable<Task>('tasks', () => supabase.from('tasks').select('id,title,status').order('created_at', { ascending: false }).limit(200));
  const [editId, setEditId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const change = (work: () => Promise<unknown>) => attempt(notify, async () => { await work(); await reload(); });
    const open = rows.filter((t) => t.status !== 'completed');
    const done = rows.filter((t) => t.status === 'completed');
    return <>
      <AddLine label="Add a task" onAdd={(title) => change(async () => ok(await supabase.from('tasks').insert({ user_id: await userId(), title }).select()))} />
      {!loaded && <SkelList rows={4} label="Loading tasks" />}
      {loaded && !rows.length && <p className="empty">Nothing to do yet. You can also ask Muxi to add a task.</p>}
      <ul className="list">{[...open, ...done].map((t) => {
        const complete = t.status === 'completed';
        const failed = t.status === 'failed';
      if (editId === t.id) {
        return <li key={t.id}>
          <form className="add" onSubmit={(e) => {
            e.preventDefault();
            const next = draft.trim();
            if (!next) return;
            void change(async () => {
              ok(await supabase.from('tasks').update({ title: next }).eq('id', t.id).select());
              setEditId(null);
            });
          }}>
            <input value={draft} maxLength={300} autoFocus aria-label="Edit task" onChange={(e) => setDraft(e.target.value)} />
            <button className="icon" aria-label="Save task"><Check /></button>
          </form>
        </li>;
      }
      return <li key={t.id} className={complete ? 'done' : failed ? 'failed' : ''}>
        <button className="tick" role="checkbox" aria-checked={complete} aria-label={t.title} onClick={() => change(async () => ok(await supabase.from('tasks').update({ status: complete ? 'queued' : 'completed' }).eq('id', t.id).select()))}>{complete && <Check />}</button>
        <span className="main">{t.title}{failed && <small>Could not finish</small>}</span>
        <button className="icon" aria-label={`Edit ${t.title}`} onClick={() => { setEditId(t.id); setDraft(t.title); }}><Pencil /></button>
        <button className="icon" aria-label={`Delete ${t.title}`} onClick={() => change(async () => ok(await supabase.from('tasks').delete().eq('id', t.id).select()))}><Trash2 /></button>
      </li>;
    })}</ul>
  </>;
}

function FilesPage({ notify }: Common) {
  const { rows, loaded, reload } = useTable<StoredFile>('stored_files', () => supabase.from('stored_files').select('id,object_path,original_filename,content_type,file_size,created_at').order('created_at', { ascending: false }));
  const picker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);
  const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
  const add = async (picked: File[]) => {
    if (!picked.length) return;
    setUploading((n) => n + picked.length);
    await Promise.all(picked.map(async (f) => {
      try { await upload(f); } catch (e) { notify(e instanceof Error ? e.message : `${f.name} could not be uploaded.`); }
      finally { setUploading((n) => n - 1); }
    }));
    await reload();
  };
  const open = (f: StoredFile) => {
    const native = Capacitor.isNativePlatform();
    const tab = native ? null : window.open('', '_blank');
    void attempt(notify, async () => {
      try { const url = await openFile(f.object_path); if (tab) tab.location.href = url; else if (native) window.open(url, '_blank'); else location.href = url; } catch (e) { tab?.close(); throw e; }
    });
  };
  return <>
    <input ref={picker} type="file" hidden multiple accept={FILE_ACCEPT} onChange={(e) => { const picked = [...(e.target.files ?? [])]; e.target.value = ''; void add(picked); }} />
    <button type="button" className="secondary" disabled={uploading > 0} onClick={() => picker.current?.click()}>
      <Plus /> {uploading > 0 ? 'Uploading…' : 'Add files'}
    </button>
    {!loaded && <SkelList rows={4} label="Loading files" />}
    {loaded && !rows.length && !uploading && <p className="empty">Files you attach here or in a chat are kept for Muxi to read.</p>}
    <ul className="list">{rows.map((f) => (
      <li key={f.id}>
        <button className="main link" onClick={() => open(f)}>{f.original_filename}<small>{size(f.file_size)}, {new Date(f.created_at).toLocaleDateString()}</small></button>
        <button className="icon" aria-label={`Delete ${f.original_filename}`} onClick={() => { if (confirm(`Delete ${f.original_filename}? Chats will no longer be able to read it.`)) void attempt(notify, async () => { await removeFile(f); await reload(); }); }}><Trash2 /></button>
      </li>
    ))}</ul>
  </>;
}

function AgentsPage({ notify, agents, active, reload, onUse, loaded }: Common & { agents: Agent[]; active: Agent | undefined; reload: () => Promise<void>; onUse: (a: Agent) => void; loaded: boolean }) {
  const [edit, setEdit] = useState<Partial<Agent> | null>(null);
  if (!loaded && !edit) return <SkelList rows={3} label="Loading agents" />;
  if (edit) {
    const save = async (e: FormEvent) => {
      e.preventDefault();
      const values = { name: (edit.name ?? '').trim(), description: edit.description?.trim() ?? '', instructions: (edit.instructions ?? '').trim() };
      if (!values.name || !values.instructions) return;
      if (await attempt(notify, async () => {
        ok(edit.id ? await supabase.from('agents').update(values).eq('id', edit.id).select() : await supabase.from('agents').insert({ ...values, user_id: await userId() }).select());
        await reload();
      })) setEdit(null);
    };
    return <form className="fields" onSubmit={save}>
      <label htmlFor="agent-name">Name<input id="agent-name" value={edit.name ?? ''} maxLength={60} required autoFocus onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
      <label htmlFor="agent-purpose">What it is for<input id="agent-purpose" value={edit.description ?? ''} maxLength={160} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></label>
      <label htmlFor="agent-instructions">Instructions<textarea id="agent-instructions" rows={7} value={edit.instructions ?? ''} maxLength={6000} required placeholder="How should this agent behave?" onChange={(e) => setEdit({ ...edit, instructions: e.target.value })} /></label>
      <div className="row"><button className="primary">Save agent</button><button type="button" className="text" onClick={() => setEdit(null)}>Cancel</button></div>
    </form>;
  }
  return <>
    {!agents.length && <p className="empty">No agents yet. Create one, or ask Muxi to help you set one up.</p>}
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

/* ---------- Shell ---------- */

const TITLES: Record<SettingsPage, string> = {
  hub: 'Settings', profile: 'Profile', voice: 'Voice', personality: 'Personality', appearance: 'Appearance',
  integrations: 'Integrations', about: 'About', privacy: 'Privacy', support: 'Support & Services',
  memory: 'Memory', tasks: 'Tasks', files: 'Files', agents: 'Agents', models: 'Models',
};

export default function Settings(props: Props) {
  const { page, onPage, onClose, notify, prefs, setPrefs, email, agents, agentsLoaded, active, reloadAgents, onUse, onChatsCleared } = props;
  const body: ReactNode = (() => {
    switch (page) {
      case 'hub': return <Hub notify={notify} onPage={onPage} email={email} onClose={onClose} />;
      case 'profile': return <ProfilePage notify={notify} />;
      case 'voice': return <VoicePage notify={notify} prefs={prefs} setPrefs={setPrefs} />;
      case 'models': return <ModelsPage notify={notify} prefs={prefs} setPrefs={setPrefs} />;
      case 'personality': return <PersonalityPage notify={notify} prefs={prefs} setPrefs={setPrefs} />;
      case 'appearance': return <AppearancePage notify={notify} prefs={prefs} setPrefs={setPrefs} />;
      case 'integrations': return <IntegrationsPage notify={notify} />;
      case 'about': return <AboutPage />;
      case 'privacy': return <PrivacyPage notify={notify} email={email} prefs={prefs} setPrefs={setPrefs} onChatsCleared={onChatsCleared} />;
      case 'support': return <Support notify={notify} />;
      case 'memory': return <MemoryPage notify={notify} prefs={prefs} />;
      case 'tasks': return <TasksPage notify={notify} />;
      case 'files': return <FilesPage notify={notify} />;
      case 'agents': return <AgentsPage notify={notify} agents={agents} active={active} reload={reloadAgents} onUse={onUse} loaded={agentsLoaded} />;
    }
  })();
  return (
    <div className="settings-page" role="dialog" aria-modal="true" aria-label={TITLES[page]}>
      <header>
        {page === 'hub'
          ? <h1>Settings</h1>
          : <button className="icon" aria-label="Back to settings" onClick={() => onPage('hub')}><ArrowLeft /></button>}
        {page !== 'hub' && <h1>{TITLES[page]}</h1>}
        <button className="icon" aria-label="Close settings" onClick={() => onClose()}><X /></button>
      </header>
      <div className="settings-body">{body}</div>
    </div>
  );
}
