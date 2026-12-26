import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  ArrowLeft, Brain, Check, Clock, Cloud, FileText, Info, ListChecks, Palette, Pencil, Pin, PinOff,
  Plus, Shield, Sparkles, Square, Trash2, User, Volume2, Wrench, X, LifeBuoy, LogOut, Download, Camera,
} from 'lucide-react';
import {
  clearMemories, deleteAccount, deleteAllChats, exportData, FILE_ACCEPT, googleDisconnect, googleStart, googleStatus, listTools, ok, openFile, removeAvatar,
  removeFile, saveProfile, upload, uploadAvatar, userId, getProfile,
} from '../lib/api';
import { DEFAULT_VOICE, READING_VOICES } from '../lib/config';
import { LIVE_VOICES, MOODS, PERSONALITIES, THEMES } from '../lib/style';
import { readAloud } from '../lib/speech';
import { supabase } from '../lib/supabase';
import type { Appearance, Job, Memory, Prefs, Profile, StoredFile, Task } from '../lib/types';
import type { ToolCatalog } from '../lib/api';
import { friendlyAuthError, passwordStrength, validUsername } from '../lib/validation';
import { useTable } from '../lib/useTable';
import Support from './Support';
import { SkelAccount, SkelCards, SkelForm, SkelList } from './Skeleton';

export type SettingsPage =
  | 'hub' | 'profile' | 'voice' | 'personality' | 'appearance' | 'integrations'
  | 'about' | 'privacy' | 'support' | 'memory' | 'tasks' | 'jobs' | 'files' | 'tools';

type Common = { notify: (t: string) => void };
type Props = Common & {
  page: SettingsPage; onPage: (p: SettingsPage) => void; onClose: () => void;
  prefs: Prefs; setPrefs: (p: Prefs) => void; email: string;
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
      { id: 'privacy', label: 'Privacy', hint: 'Export, delete and sign out', icon: Shield },
    ],
  },
  {
    title: 'How Muxi feels',
    items: [
      { id: 'personality', label: 'Personality', hint: 'Tone, mood and memory', icon: Sparkles },
      { id: 'voice', label: 'Voice', hint: 'Live voice, language and reading', icon: Volume2 },
      { id: 'appearance', label: 'Appearance', hint: 'Theme, accent and text size', icon: Palette },
    ],
  },
  {
    title: 'Your library',
    items: [
      { id: 'memory', label: 'Memory', hint: 'Facts you asked Muxi to keep', icon: Brain },
      { id: 'tasks', label: 'Tasks', hint: 'Things Muxi is tracking for you', icon: ListChecks },
      { id: 'jobs', label: 'Jobs', hint: 'Things Muxi runs on its own', icon: Clock },
      { id: 'files', label: 'Files', hint: 'Pictures and documents you shared', icon: FileText },
      { id: 'tools', label: 'Tools', hint: 'What Muxi may run for you', icon: Wrench },
    ],
  },
  {
    title: 'Connections & help',
    items: [
      { id: 'integrations', label: 'Integrations', hint: 'Google Calendar, Gmail, Drive, Sheets', icon: Cloud },
      { id: 'support', label: 'Support & Services', hint: 'Get help or report a problem', icon: LifeBuoy },
      { id: 'about', label: 'About', hint: 'Version, what Muxi can do', icon: Info },
    ],
  },
];

function Hub({ onPage, email, onClose }: Common & { onPage: (p: SettingsPage) => void; email: string; onClose: () => void }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { void getProfile().then(setProfile).catch(() => {}).finally(() => setLoaded(true)); }, []);
  return (
    <div className="settings-hub">
      <p className="note">Look and feel, your library and connections. Models stay in the chat bar.</p>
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
      <p className="note">This is how Muxi addresses you and how other people see your account.</p>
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
      <p className="note">Live voice uses your microphone, keeps running if you leave the screen, and can be interrupted at any time. Reading voice reads answers aloud from the chat. Choose the AI model from the chat bar.</p>
    </div>
  );
}

/* ---------- Personality ---------- */

function PersonalityPage({ prefs, setPrefs }: Common & { prefs: Prefs; setPrefs: (p: Prefs) => void }) {
  return (
    <div className="fields">
      <p className="note">Personality is how Muxi writes. Mood is how Muxi feels in the room. It also moves with what is happening, the way a person would — you can still set it here.</p>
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
      <p className="note">Personality stays until you change it. Mood lingers, then shifts with the conversation. Memory lets Muxi recall facts you asked it to remember.</p>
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
      <p className="note">Themes change the whole app — chat, live voice, settings and sign-in. Reduce motion if animations feel too much.</p>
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
      <p className="note">Muxi is a personal AI assistant by Omux VI. It thinks ahead, decides, learns from what you approve, chats, draws, searches the web, finds videos, runs scheduled jobs, reads files and talks with you by voice — even if you leave the app mid-call.</p>
      <h3 className="section-title">Features</h3>
      <ul className="feature-grid about-list">
        <li><strong>Chat</strong><span>Streaming answers with sources, charts, images and file reading</span></li>
        <li><strong>Images</strong><span>Muxi draws pictures when you ask, stored privately in your files</span></li>
        <li><strong>Voice</strong><span>Live talk with a mouth-synced companion you can interrupt</span></li>
        <li><strong>Mood</strong><span>Steady, calm, focused, warm, serious, bright, love, curious, shy, stubborn, jealous, shame or rude</span></li>
        <li><strong>Themes</strong><span>Midnight, Aurora, Dawn, Light, Neumorph, Glass and more</span></li>
        <li><strong>Models</strong><span>Pick Auto or a working model from the chat bar</span></li>
        <li><strong>Tools</strong><span>A live catalog you can turn on or off. Shell, ADB and browser automation require a separate configured worker</span></li>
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

/* ---------- Memory / Tasks / Files ---------- */

function MemoryPage({ notify, prefs }: Common & { prefs: Prefs }) {
  const { rows, loaded, reload } = useTable<Memory>('memories', () => supabase.from('memories').select('id,content,memory_value,pinned').order('pinned', { ascending: false }).order('created_at', { ascending: false }));
  const [editId, setEditId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const change = (work: () => Promise<unknown>) => attempt(notify, async () => { await work(); await reload(); });
  return <>
    <p className="note">Muxi only keeps facts you approve. Pin the ones that should always be in mind.</p>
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
      <p className="note">Ask Muxi to add a reminder, or type one here. Completed tasks stay until you delete them.</p>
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

function JobsPage({ notify }: Common) {
  const { rows, loaded, reload } = useTable<Job>('scheduled_jobs', () => supabase.from('scheduled_jobs').select('id,title,prompt,schedule,hour,minute,enabled,next_run_at,last_run_at,last_status').order('created_at', { ascending: false }).limit(100));
  const change = (work: () => Promise<unknown>) => attempt(notify, async () => { await work(); await reload(); });
  const when = (iso: string | null) => {
    if (!iso) return '';
    const at = new Date(iso);
    if (!Number.isFinite(at.getTime())) return '';
    return at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  };
  return <>
    <p className="note">Muxi can search, brief and check on a schedule without being asked each time. Ask in chat, or add a daily job here.</p>
    <AddLine label="Something Muxi should do every day" onAdd={(prompt) => change(async () => ok(await supabase.from('scheduled_jobs').insert({
      user_id: await userId(), title: prompt.slice(0, 80), prompt, schedule: 'daily', hour: 8, minute: 0,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      next_run_at: new Date(Date.now() + 86_400_000).toISOString(),
    }).select()))} />
    {!loaded && <SkelList rows={4} label="Loading jobs" />}
    {loaded && !rows.length && <p className="empty">No scheduled jobs yet. You can also ask Muxi to run something every day.</p>}
    <ul className="list">{rows.map((j) => (
      <li key={j.id} className={j.enabled ? '' : 'done'}>
        <span className="main">{j.title}<small>{j.schedule}{j.last_run_at ? ` · last ${when(j.last_run_at)}` : ` · next ${when(j.next_run_at)}`}{j.last_status === 'error' ? ' · last run failed' : ''}</small></span>
        <button className="icon" aria-label={j.enabled ? `Pause ${j.title}` : `Resume ${j.title}`} onClick={() => change(async () => ok(await supabase.from('scheduled_jobs').update({ enabled: !j.enabled }).eq('id', j.id).select()))}>{j.enabled ? <Square /> : <Clock />}</button>
        <button className="icon" aria-label={`Delete ${j.title}`} onClick={() => change(async () => ok(await supabase.from('scheduled_jobs').delete().eq('id', j.id).select()))}><Trash2 /></button>
      </li>
    ))}</ul>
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
    <p className="note">Files you attach in chat or here stay private. Muxi can read images, PDFs and text up to 12 MB.</p>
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

/* ---------- Tools ---------- */

function ToolsPage({ notify, prefs, setPrefs }: Common & { prefs: Prefs; setPrefs: (p: Prefs) => void }) {
  const [catalog, setCatalog] = useState<ToolCatalog | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    void listTools().then(setCatalog).catch(() => notify('Tools could not be loaded.')).finally(() => setLoaded(true));
  }, [notify]);
  const off = new Set(prefs.disabledTools ?? []);
  const toggle = (name: string) => {
    if (name === 'list_tools') return;
    const next = new Set(off);
    if (next.has(name)) next.delete(name); else next.add(name);
    setPrefs({ disabledTools: [...next] });
  };
  const groups = new Map<string, ToolCatalog['available']>();
  for (const tool of catalog?.available ?? []) {
    const list = groups.get(tool.label) ?? [];
    list.push(tool);
    groups.set(tool.label, list);
  }
  return (
    <div className="fields">
      <p className="note">Muxi only runs tools that are on and healthy. Turn one off and it will not be offered until you turn it back on. Shell, ADB and browser tools run only on a separately configured worker, never on this device.</p>
      {!loaded && <SkelList rows={6} label="Loading tools" />}
      {loaded && [...groups.entries()].map(([label, tools]) => (
        <section key={label} className="settings-group">
          <h3>{label}</h3>
          <ul className="list">{tools.map((tool) => (
            <li key={tool.name}>
              <div className="settings-text">
                <strong>{tool.name}</strong>
                <small>{tool.summary}{tool.status === 'needs_setup' ? ' · needs setup' : tool.status === 'off' || off.has(tool.name) ? ' · off' : ''}</small>
              </div>
              {tool.name !== 'list_tools' && (
                <label className="switch">
                  <input type="checkbox" role="switch" checked={!off.has(tool.name)} onChange={() => toggle(tool.name)} />
                </label>
              )}
            </li>
          ))}</ul>
        </section>
      ))}
      {loaded && (catalog?.unavailable.length ?? 0) > 0 && (
        <section className="settings-group">
          <h3>Unavailable or turned off</h3>
          <ul className="list">{catalog!.unavailable.map((item) => (
            <li key={item.id}><div className="settings-text"><strong>{item.title}</strong><small>{item.reason}</small></div></li>
          ))}</ul>
        </section>
      )}
    </div>
  );
}

/* ---------- Shell ---------- */

const TITLES: Record<SettingsPage, string> = {
  hub: 'Settings', profile: 'Profile', voice: 'Voice', personality: 'Personality', appearance: 'Appearance',
  integrations: 'Integrations', about: 'About', privacy: 'Privacy', support: 'Support & Services',
  memory: 'Memory', tasks: 'Tasks', jobs: 'Jobs', files: 'Files', tools: 'Tools',
};

export default function Settings(props: Props) {
  const { page, onPage, onClose, notify, prefs, setPrefs, email, onChatsCleared } = props;
  const body: ReactNode = (() => {
    switch (page) {
      case 'hub': return <Hub notify={notify} onPage={onPage} email={email} onClose={onClose} />;
      case 'profile': return <ProfilePage notify={notify} />;
      case 'voice': return <VoicePage notify={notify} prefs={prefs} setPrefs={setPrefs} />;
      case 'personality': return <PersonalityPage notify={notify} prefs={prefs} setPrefs={setPrefs} />;
      case 'appearance': return <AppearancePage notify={notify} prefs={prefs} setPrefs={setPrefs} />;
      case 'integrations': return <IntegrationsPage notify={notify} />;
      case 'about': return <AboutPage />;
      case 'privacy': return <PrivacyPage notify={notify} email={email} prefs={prefs} setPrefs={setPrefs} onChatsCleared={onChatsCleared} />;
      case 'support': return <Support notify={notify} />;
      case 'memory': return <MemoryPage notify={notify} prefs={prefs} />;
      case 'tasks': return <TasksPage notify={notify} />;
      case 'jobs': return <JobsPage notify={notify} />;
      case 'files': return <FilesPage notify={notify} />;
      case 'tools': return <ToolsPage notify={notify} prefs={prefs} setPrefs={setPrefs} />;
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
