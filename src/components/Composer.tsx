import { useEffect, useRef, useState } from 'react';
import { ArrowUp, AudioLines, Brain, Check, ChevronDown, Cpu, FileText, Globe, LoaderCircle, Plus, Square, X } from 'lucide-react';
import { FILE_ACCEPT, listModels, peekModels, upload } from '../lib/api';
import type { Attachment, ModelChoice, ModelProvider } from '../lib/types';
import { SkelList } from './Skeleton';

type Props = {
  name: string; busy: boolean; think: boolean; search: boolean; offline?: boolean;
  setThink: (v: boolean) => void; setSearch: (v: boolean) => void;
  model: ModelChoice | null; setModel: (m: ModelChoice | null) => void;
  onSend: (text: string, files: Attachment[]) => Promise<boolean>; onStop: () => void; onVoice: () => void; notify: (t: string) => void;
};

export default function Composer({ name, busy, think, search, offline, setThink, setSearch, model, setModel, onSend, onStop, onVoice, notify }: Props) {
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const ready = (text.trim() || files.length) && !uploading;

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  const add = async (picked: File[]) => {
    const room = 5 - files.length - uploading;
    if (picked.length > room) notify('You can attach up to 5 files to a message.');
    const batch = picked.slice(0, Math.max(0, room));
    setUploading((n) => n + batch.length);
    await Promise.all(batch.map(async (f) => {
      try {
        const preview = f.type.startsWith('image/') ? URL.createObjectURL(f) : undefined;
        const saved = await upload(f);
        setFiles((now) => [...now, { ...saved, preview }]);
      }
      catch (e) { notify(e instanceof Error ? e.message : `${f.name} could not be uploaded.`); }
      finally { setUploading((n) => n - 1); }
    }));
  };
  const drop = (id: string) => {
    setFiles((now) => {
      const gone = now.find((x) => x.id === id);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      return now.filter((x) => x.id !== id);
    });
  };
  const send = async () => {
    if (!ready || busy || offline) return;
    const draft = { text: text.trim(), files };
    setText('');
    setFiles([]);
    if (!await onSend(draft.text, draft.files)) {
      setText((now) => now || draft.text);
      setFiles((now) => (now.length ? now : draft.files));
    } else {
      for (const f of draft.files) if (f.preview) URL.revokeObjectURL(f.preview);
    }
  };

  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(); }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void add([...e.dataTransfer.files]); }}>
      {(files.length > 0 || uploading > 0) && (
        <div className="files">
          {files.map((f) => <span className="file" key={f.id}>{f.preview ? <img src={f.preview} alt="" /> : <FileText />} <span>{f.name}</span><button type="button" className="icon" aria-label={`Remove ${f.name}`} onClick={() => drop(f.id)}><X /></button></span>)}
          {uploading > 0 && <span className="file"><LoaderCircle className="spin" /> Uploading</span>}
        </div>
      )}
      {text.length > 28000 && <p className="count">{text.length.toLocaleString()} / 32,000</p>}
      <textarea ref={area} rows={1} value={text} maxLength={32000} aria-label={`Message ${name}`} placeholder={offline ? 'Reconnect to talk to Muxi' : `Message ${name}`}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); void add([...e.clipboardData.files]); } }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches) { e.preventDefault(); void send(); }
        }} />
      <div className="row">
        <button type="button" className="icon" aria-label="Attach files" onClick={() => picker.current?.click()}><Plus /></button>
        <input ref={picker} type="file" hidden multiple accept={FILE_ACCEPT} onChange={(e) => { const picked = [...(e.target.files ?? [])]; e.target.value = ''; void add(picked); }} />
        <button type="button" className="icon tool" aria-label="DeepThink" title="DeepThink" aria-pressed={think} onClick={() => setThink(!think)}><Brain /></button>
        <button type="button" className="icon tool" aria-label="Search the web" title="Search" aria-pressed={search} onClick={() => setSearch(!search)}><Globe /></button>
        <ModelPicker model={model} setModel={setModel} notify={notify} />
        <span className="grow" />
        {busy ? <button key="stop" type="button" className="send" aria-label="Stop" onClick={onStop}><Square fill="currentColor" size={14} /></button>
          : ready || uploading ? <button key="send" className="send" aria-label="Send" disabled={!ready || offline}><ArrowUp /></button>
            : <button key="talk" type="button" className="send" aria-label="Talk to Muxi" onClick={() => { if (offline) notify('You are offline. Reconnect to talk to Muxi.'); else onVoice(); }}><AudioLines /></button>}
      </div>
    </form>
  );
}

function ModelPicker({ model, setModel, notify }: { model: ModelChoice | null; setModel: (m: ModelChoice | null) => void; notify: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [providers, setProviders] = useState<ModelProvider[]>(() => peekModels());
  const [loaded, setLoaded] = useState(() => peekModels().length > 0);
  const box = useRef<HTMLDivElement>(null);
  const auto = !model?.provider || !model?.id;
  const label = auto ? 'Auto' : model.id.replace(/:free$/i, '').split('/').pop() ?? 'Model';

  useEffect(() => {
    void listModels()
      .then((data) => setProviders(data.providers))
      .catch(() => { if (!peekModels().length) notify('Models could not be loaded. Check your connection.'); })
      .finally(() => setLoaded(true));
  }, [notify]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const timer = window.setTimeout(() => document.addEventListener('click', close), 0);
    return () => { clearTimeout(timer); document.removeEventListener('click', close); };
  }, [open]);

  const load = () => setOpen((v) => !v);

  const q = query.trim().toLowerCase();
  const shown = providers.map((p) => ({
    ...p,
    models: (Array.isArray(p.models) ? p.models : []).filter((m) => !q || m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q) || p.label.toLowerCase().includes(q)),
  })).filter((p) => p.models.length);

  return (
    <div className="model-picker" ref={box}>
      <button type="button" className="pill compact" aria-haspopup="listbox" aria-expanded={open} aria-label="Choose model" onClick={load}>
        <Cpu /> <span>{label}</span> <ChevronDown />
      </button>
      {open && (
        <div className="model-menu" role="listbox" aria-label="AI models">
          <p className="note">Pick Auto, or a working model. Muxi falls back if your pick is busy.</p>
          <input type="search" aria-label="Search models" placeholder="Search models" value={query} onChange={(e) => setQuery(e.target.value)} />
          <button type="button" role="option" aria-selected={auto} className={auto ? 'on' : ''} onClick={() => { setModel(null); setOpen(false); }}>
            <strong>Auto</strong><small>Fastest working model</small>{auto && <Check />}
          </button>
          {!loaded && <SkelList rows={5} label="Loading models" />}
          {loaded && !shown.length && <p className="note">No models are reachable right now.</p>}
          {shown.map((p) => (
            <section key={p.id}>
              <h3>{p.label}</h3>
              {p.models.slice(0, 32).map((m) => {
                const on = model?.provider === p.id && model?.id === m.id;
                return (
                  <button key={m.id} type="button" role="option" aria-selected={on} disabled={!p.configured} className={on ? 'on' : ''} onClick={() => { setModel({ provider: p.id, id: m.id }); setOpen(false); }}>
                    <strong>{m.label}</strong>
                    <small>{[m.free ? 'Free' : null, m.think ? 'DeepThink' : null].filter(Boolean).join(' · ') || p.label}</small>
                    {on && <Check />}
                  </button>
                );
              })}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
