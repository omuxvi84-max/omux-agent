import { useEffect, useState } from 'react';
import LoveFx from './LoveFx';
import Mascot from './Mascot';

/** First paint: companion, name and a quiet progress line while the session is restored. */
export default function Splash({ ready }: { ready: boolean }) {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => setGone(true), 420);
    return () => clearTimeout(timer);
  }, [ready]);
  if (gone) return null;
  return (
    <div className={`splash gate${ready ? ' leaving' : ''}`} role="status" aria-label="Starting Muxi">
      <LoveFx dense />
      <Mascot size={148} state="idle" />
      <h1>Muxi</h1>
      <p>Your personal AI assistant</p>
      <div className="splash-bar"><i /></div>
      <small>Omux VI</small>
    </div>
  );
}
