import { useEffect, useRef, useState } from 'react';
import { ArrowUp, AudioLines, Brain, FileText, Globe, LoaderCircle, Plus, Square, X } from 'lucide-react';
import { FILE_ACCEPT, upload } from '../lib/api';
import type { Attachment } from '../lib/types';

type Props = {
  name: string; busy: boolean; think: boolean; search: boolean; offline?: boolean;
  setThink: (v: boolean) => void; setSearch: (v: boolean) => void;
  onSend: (text: string, files: Attachment[]) => Promise<boolean>; onStop: () => void; onVoice: () => void; notify: (t: string) => void;
};

export default function Composer({ name, busy, think, search, offline, setThink, setSearch, onSend, onStop, onVoice, notify }: Props) {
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
      // Do not lose what the user wrote.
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
          // On touch keyboards Enter makes a new line; there is a send button right there.
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches) { e.preventDefault(); void send(); }
        }} />
      <div className="row">
        <button type="button" className="pill" aria-pressed={think} onClick={() => setThink(!think)}><Brain /> DeepThink</button>
        <button type="button" className="pill" aria-pressed={search} onClick={() => setSearch(!search)}><Globe /> Search</button>
        <span className="grow" />
        <button type="button" className="icon" aria-label="Attach files" onClick={() => picker.current?.click()}><Plus /></button>
        <input ref={picker} type="file" hidden multiple accept={FILE_ACCEPT} onChange={(e) => { const picked = [...(e.target.files ?? [])]; e.target.value = ''; void add(picked); }} />
        {/* Separate keys: reusing one element would turn Stop into Send in the middle of a tap and send again. */}
        {busy ? <button key="stop" type="button" className="send" aria-label="Stop" onClick={onStop}><Square fill="currentColor" size={14} /></button>
          : ready || uploading ? <button key="send" className="send" aria-label="Send" disabled={!ready || offline}><ArrowUp /></button>
            : <button key="talk" type="button" className="send" aria-label="Talk to Muxi" onClick={() => { if (offline) notify('You are offline. Reconnect to talk to Muxi.'); else onVoice(); }}><AudioLines /></button>}
      </div>
    </form>
  );
}
