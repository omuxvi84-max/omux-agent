import { memo, useEffect, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, FileText, LoaderCircle, RotateCcw, Volume2 } from 'lucide-react';
import { previewAttachment } from '../lib/api';
import type { Attachment, GeneratedImage, Message, Video } from '../lib/types';

// Turns [1] and 【1】 into links to the matching source.
function cite(message: Message): string {
  const sources = message.metadata?.sources ?? [];
  if (!sources.length) return message.content;
  return message.content.replace(/【(\d+)[^】]*】/g, '[$1]').replace(/\[(\d+)\](?!\()/g, (whole, n) => {
    const source = sources[Number(n) - 1];
    return source ? `[\\[${n}\\]](<${source.url}>)` : whole;
  });
}

function ChartBlock({ raw }: { raw: string }) {
  let data: { type?: string; title?: string; items?: { label: string; value: number }[] } | null = null;
  try { data = JSON.parse(raw); } catch { return <pre><code>{raw}</code></pre>; }
  const items = (data?.items ?? []).filter((i) => i && typeof i.label === 'string' && Number.isFinite(Number(i.value))).slice(0, 12);
  if (!items.length) return <pre><code>{raw}</code></pre>;
  const max = Math.max(...items.map((i) => Math.abs(Number(i.value))), 1);
  return (
    <figure className="chart">
      {data?.title && <figcaption>{data.title}</figcaption>}
      <ul className={data?.type === 'row' ? 'chart-row' : 'chart-bar'}>
        {items.map((i) => (
          <li key={i.label}>
            <span className="chart-label">{i.label}</span>
            <span className="chart-track"><i style={{ width: `${Math.max(4, (Math.abs(Number(i.value)) / max) * 100)}%` }} /></span>
            <span className="chart-value">{i.value}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

function youtubeVideos(text: string, extra: Video[] = []): Video[] {
  const found = new Map<string, Video>();
  for (const v of extra) if (/^[\w-]{6,20}$/.test(v.id)) found.set(v.id, v);
  const re = /(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]{11})/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const id = match[1];
    if (!found.has(id)) found.set(id, { id, title: 'YouTube video', channel: '', thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, url: `https://www.youtube.com/watch?v=${id}` });
  }
  return [...found.values()];
}

function embedUrl(id: string): string {
  const origin = typeof location !== 'undefined' ? location.origin : '';
  const params = new URLSearchParams({ autoplay: '1', playsinline: '1', rel: '0', modestbranding: '1', fs: '1' });
  if (/^https?:\/\//i.test(origin)) params.set('origin', origin);
  return `https://www.youtube.com/embed/${encodeURIComponent(id)}?${params}`;
}

function VideoCard({ video }: { video: Video }) {
  const [play, setPlay] = useState(false);
  return (
    <article className="yt">
      {play
        ? <iframe
            title={video.title}
            src={embedUrl(video.id)}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
          />
        : <button type="button" className="yt-thumb" onClick={() => setPlay(true)} aria-label={`Play ${video.title}`}>
            <img src={video.thumb || `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`} alt="" />
            <span className="yt-play" aria-hidden="true" />
          </button>}
      <div className="yt-meta">
        <strong>{video.title}</strong>
        {video.channel && <small>{video.channel}</small>}
        <a href={video.url} target="_blank" rel="noopener noreferrer">Open on YouTube</a>
      </div>
    </article>
  );
}

function UserText({ text }: { text: string }) {
  const parts = text.split(/(https?:\/\/[^\s<]+)/g);
  return <p>{parts.map((part, i) => (/^https?:\/\//.test(part)
    ? <a key={i} href={part} target="_blank" rel="noopener noreferrer">{part}</a>
    : <span key={i}>{part}</span>))}</p>;
}

function codeText(node: unknown): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(codeText).join('');
  if (typeof node === 'object' && node && 'props' in node) return codeText((node as { props: { children?: unknown } }).props.children);
  return '';
}

function CodeBlock({ children }: { children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codeText(children).replace(/\n$/, ''));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked */ }
  };
  return (
    <div className="code">
      <button type="button" className="icon copy-code" aria-label={copied ? 'Copied' : 'Copy code'} onClick={() => void copy()}>{copied ? <Check /> : <Copy />}</button>
      <pre>{children}</pre>
    </div>
  );
}

function FileChip({ file }: { file: Attachment }) {
  const [src, setSrc] = useState(file.preview ?? null);
  useEffect(() => {
    if (src || !file.type?.startsWith('image/')) return;
    let live = true;
    void previewAttachment(file.id).then((url) => { if (live && url) setSrc(url); }).catch(() => {});
    return () => { live = false; };
  }, [file.id, file.type, src]);
  if (src) return <a className="file-image" href={src} target="_blank" rel="noopener noreferrer"><img src={src} alt={file.name} /></a>;
  return <span className="file"><FileText /> {file.name}</span>;
}

function Picture({ img }: { img: GeneratedImage }) {
  const [src, setSrc] = useState(img.url ?? null);
  useEffect(() => {
    if (src) return;
    let live = true;
    void previewAttachment(img.id).then((url) => { if (live && url) setSrc(url); }).catch(() => {});
    return () => { live = false; };
  }, [img.id, src]);
  if (src) return <a className="file-image" href={src} target="_blank" rel="noopener noreferrer"><img src={src} alt={img.alt} /></a>;
  return <span className="file"><FileText /> {img.alt}</span>;
}

type Props = { message: Message; last: boolean; status: string; reading: 'loading' | 'playing' | null; onRetry: () => void; onSpeak: (m: Message) => void };

function MessageItem({ message: m, last, status, reading, onRetry, onSpeak }: Props) {
  const [copied, setCopied] = useState(false);
  if (m.role === 'user') {
    const clips = youtubeVideos(m.content);
    return (
      <article className="message user" aria-label="You">
        {(m.attachments ?? []).map((a) => <FileChip key={a.id} file={a} />)}
        {m.content && <UserText text={m.content} />}
        {clips.length > 0 && <div className="yt-list">{clips.map((v) => <VideoCard key={v.id} video={v} />)}</div>}
      </article>
    );
  }
  const streaming = m.status === 'streaming';
  const videos = youtubeVideos(m.content, m.metadata?.videos ?? []);
  const pictures = (m.metadata?.images ?? []) as GeneratedImage[];
  const copy = async () => {
    try { await navigator.clipboard.writeText(m.content); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  };
  return (
    <article className="message assistant" aria-label="Muxi" aria-busy={streaming}>
      {(m.metadata?.tools ?? []).filter((t) => t.status !== 'awaiting_approval').map((t, i) => <p className="tool" key={i}>{t.status === 'failed' ? `Could not finish: ${t.summary}` : t.summary}</p>)}
      {m.content && (
        // Remote images are not rendered: a random URL could leak what is in the chat.
        <Markdown remarkPlugins={[remarkGfm]} disallowedElements={['img']} urlTransform={(url) => (/^https?:\/\//i.test(url) ? url : '')} components={{
          a: ({ href, children }) => (/^https?:\/\//i.test(href ?? '') ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>),
          table: ({ children }) => <div className="scroll"><table>{children}</table></div>,
          pre: ({ children }) => {
            const child = Array.isArray(children) ? children[0] : children;
            const props = (child && typeof child === 'object' && 'props' in child) ? (child as { props: { className?: string; children?: unknown } }).props : null;
            if (props?.className?.includes('language-chart')) return <ChartBlock raw={String(props.children ?? '').trim()} />;
            return <CodeBlock>{children}</CodeBlock>;
          },
        }}>{cite(m)}</Markdown>
      )}
      {pictures.length > 0 && <div className="yt-list">{pictures.map((img) => <Picture key={img.id} img={img} />)}</div>}
      {videos.length > 0 && <div className="yt-list">{videos.map((v) => <VideoCard key={v.id} video={v} />)}</div>}
      {streaming && (!m.content || status) && <p className="working">{status || 'Thinking'}</p>}
      {m.status === 'error' && <p className="note bad" role="alert">{m.error || 'Something went wrong.'}</p>}
      {m.metadata?.stopped && <p className="tool">You stopped this answer.</p>}
      {(m.metadata?.sources ?? []).length > 0 && (
        <details className="sources">
          <summary>{m.metadata.sources.length === 1 ? "1 source" : `${m.metadata.sources.length} sources`}</summary>
          <ol>{m.metadata.sources.map((s, i) => {
            let host = '';
            try { host = new URL(s.url).hostname.replace(/^www\./, ''); } catch { /* not a URL */ }
            return <li key={i}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a> {host && <span>{host}</span>}</li>;
          })}</ol>
        </details>
      )}
      {!streaming && (
        <div className="actions">
          {m.content && <button className="icon" aria-label={copied ? 'Copied' : 'Copy'} onClick={copy}>{copied ? <Check /> : <Copy />}</button>}
          {m.content && <button className="icon" aria-label={reading ? 'Stop reading' : 'Read aloud'} onClick={() => onSpeak(m)}>{reading === 'loading' ? <LoaderCircle className="spin" /> : reading ? <span className="bars"><i /><i /><i /></span> : <Volume2 />}</button>}
          {last && <button className="icon" aria-label="Try again" onClick={onRetry}><RotateCcw /></button>}
        </div>
      )}
    </article>
  );
}
export default memo(MessageItem);
