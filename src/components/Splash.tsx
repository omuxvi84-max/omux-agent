import { useEffect, useState } from 'react';
import Logo from './Logo';

/** First paint: brand mark, name and a quiet progress line while the session is restored. */
export default function Splash({ ready }: { ready: boolean }) {
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => setGone(true), 420);
    return () => clearTimeout(timer);
  }, [ready]);
  if (gone) return null;
  return (
    <div className={`splash${ready ? ' leaving' : ''}`} role="status" aria-label="Starting Muxi">
      <div className="splash-mark">
        <Logo size={72} />
      </div>
      <h1>Muxi</h1>
      <p>Your personal AI assistant</p>
      <div className="splash-bar"><i /></div>
      <small>Omux VI</small>
    </div>
  );
}
