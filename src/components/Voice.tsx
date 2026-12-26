import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, X } from 'lucide-react';
import Orb from './Orb';
import { LiveSession, type LiveState } from '../lib/live';

type Props = {
  language: 'en' | 'ny'; setLanguage: (l: 'en' | 'ny') => void;
  voice: string; setVoice: (v: string) => void;
  conversationId: string | null; agentId: string | null;
  onTurn: (user: string, muxi: string) => void; onClose: () => void;
};
const VOICES = ['Aoede', 'Kore', 'Puck', 'Charon'] as const;
const LABEL: Record<LiveState, string> = { connecting: 'Connecting', listening: 'Listening', speaking: 'Speaking. Talk any time to interrupt.', reconnecting: 'Reconnecting', closed: 'Voice ended' };

export default function Voice({ language, setLanguage, voice, setVoice, conversationId, agentId, onTurn, onClose }: Props) {
  const [state, setState] = useState<LiveState>('connecting');
  const [caption, setCaption] = useState({ user: '', muxi: '' });
  const [error, setError] = useState('');
  const [muted, setMuted] = useState(false);
  const session = useRef<LiveSession | null>(null);
  const energy = useCallback(() => session.current?.energy ?? 0, []);
  const words = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = words.current; if (el) el.scrollTop = el.scrollHeight; }, [caption]);
  const turn = useRef(onTurn);
  turn.current = onTurn;

  const start = (lang: 'en' | 'ny', voiceName = voice) => {
    session.current?.stop();
    setError('');
    setMuted(false);
    setCaption({ user: '', muxi: '' });
    const live: LiveSession = new LiveSession({ language: lang, voice: voiceName, conversationId: conversationId ?? undefined, agentId }, {
      onState: (s) => { if (session.current === live) setState(s); },
      onCaption: (user, muxi) => { if (session.current === live) setCaption({ user, muxi }); },
      onTurn: (user, muxi) => turn.current(user, muxi),
      onEnd: (message) => { if (session.current === live && message) setError(message); },
    });
    session.current = live;
    void live.start();
  };
  useEffect(() => {
    start(language);
    return () => { const live = session.current; session.current = null; live?.stop(); };
    // Runs once; changing language restarts explicitly below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="voice" role="dialog" aria-modal="true" aria-label="Voice chat">
      <div className="languages" role="group" aria-label="Language">
        {([['en', 'English'], ['ny', 'Chichewa']] as const).map(([id, label]) => (
          <button key={id} className="pill" aria-pressed={language === id} onClick={() => { if (id !== language) { setLanguage(id); start(id, voice); } }}>{label}</button>
        ))}
      </div>
      <div className="languages" role="group" aria-label="Voice">
        {VOICES.map((id) => (
          <button key={id} className="pill" aria-pressed={voice === id} onClick={() => { if (id !== voice) { setVoice(id); start(language, id); } }}>{id}</button>
        ))}
      </div>
      <Orb state={error ? 'closed' : state} energy={energy} />
      <p className="state" role="status">{error || (muted && state === 'listening' ? 'Microphone off' : LABEL[state])}</p>
      <div className="captions" ref={words}>
        {(state === 'connecting' || state === 'reconnecting') && !caption.user && !caption.muxi && (
          <div className="skel-stack" aria-busy="true" aria-label="Connecting"><i className="skel med" /><i className="skel short" /></div>
        )}
        {caption.user && <p>{caption.user}</p>}{caption.muxi && <p className="muxi">{caption.muxi}</p>}
      </div>
      <div className="row">
        {error ? <button className="primary" onClick={() => start(language)}>Try again</button>
          : <button className="round" aria-label={muted ? 'Turn microphone on' : 'Turn microphone off'} aria-pressed={muted} onClick={() => { if (!session.current) return; session.current.muted = !muted; setMuted(!muted); }}>{muted ? <MicOff /> : <Mic />}</button>}
        <button className="round end" aria-label="End voice chat" autoFocus onClick={onClose}><X /></button>
      </div>
    </div>
  );
}
