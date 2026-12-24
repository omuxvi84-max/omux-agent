import { memo, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, FileText, LoaderCircle, RotateCcw, Volume2 } from 'lucide-react';
import type { Message } from '../lib/types';

// Turns [1] and 【1】 into links to the matching source.
function cite(message: Message): string {
  const { sources } = message.metadata;
  if (!sources.length) return message.content;
  return message.content.replace(/【(\d+)[^】]*】/g, '[$1]').replace(/\[(\d+)\](?!\()/g, (whole, n) => {
    const source = sources[Number(n) - 1];
    return source ? `[\\[${n}\\]](<${source.url}>)` : whole;
  });
}

type Props = { message: Message; last: boolean; status: string; reading: 'loading' | 'playing' | null; onRetry: () => void; onSpeak: (m: Message) => void };

function MessageItem({ message: m, last, status, reading, onRetry, onSpeak }: Props) {
  const [copied, setCopied] = useState(false);
  if (m.role === 'user') {
    return (
      <article className="message user" aria-label="You">
        {m.attachments.map((a) => <span className="file" key={a.id}><FileText /> {a.name}</span>)}
        {m.content && <p>{m.content}</p>}
      </article>
    );
  }
  const streaming = m.status === 'streaming';
  const copy = async () => {
    try { await navigator.clipboard.writeText(m.content); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  };
  return (
    <article className="message assistant" aria-label="Muxi" aria-busy={streaming}>
      {m.metadata.tools.filter((t) => t.status !== 'awaiting_approval').map((t, i) => <p className="tool" key={i}>{t.status === 'failed' ? `Could not finish: ${t.summary}` : t.summary}</p>)}
      {m.content && (
        // Images are not rendered: a remote image could leak what is in the chat.
        <Markdown remarkPlugins={[remarkGfm]} disallowedElements={['img']} components={{
          a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
          table: ({ children }) => <div className="scroll"><table>{children}</table></div>,
        }}>{cite(m)}</Markdown>
      )}
      {streaming && (!m.content || status) && <p className="working">{status || 'Thinking'}</p>}
      {m.status === 'error' && <p className="note bad" role="alert">{m.error || 'Something went wrong.'}</p>}
      {m.metadata.stopped && <p className="tool">You stopped this answer.</p>}
      {m.metadata.sources.length > 0 && (
        <details className="sources">
          <summary>{m.metadata.sources.length === 1 ? "1 source" : `${m.metadata.sources.length} sources`}</summary>
          <ol>{m.metadata.sources.map((s, i) => <li key={i}><a href={s.url} target="_blank" rel="noopener noreferrer">{s.title}</a> <span>{new URL(s.url).hostname.replace(/^www\./, '')}</span></li>)}</ol>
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
