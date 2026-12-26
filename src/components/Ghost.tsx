import { useEffect, useRef } from 'react';
import ghost from '../assets/ghost.jpg';
import type { LiveState } from '../lib/live';

export type GhostState = LiveState | 'idle' | 'thinking';

type Props = {
  size?: number;
  state?: GhostState;
  energy?: () => number;
  interactive?: boolean;
  label?: string;
  onPress?: () => void;
};

/** Chat companion: the ghost character, not the voice orb. */
export default function Ghost({ size = 168, state = 'idle', energy, interactive, label, onPress }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const live = useRef({ state, energy });
  live.current = { state, energy };

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const still = (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
      || document.documentElement.dataset.reduceMotion === 'true';
    let frame = 0;
    let glow = 0.4;
    let before = performance.now();
    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - before) / 1000);
      before = now;
      const { state: s, energy: read } = live.current;
      const speaking = s === 'speaking';
      const listening = s === 'listening';
      const target = still ? 0.4 : speaking ? Math.min(1, 0.55 + (read?.() ?? 0) * 0.45) : listening ? 0.7 : s === 'connecting' || s === 'reconnecting' ? 0.55 : s === 'thinking' ? 0.58 : 0.4;
      glow += (target - glow) * (1 - Math.exp(-dt * 4));
      el.style.setProperty('--glow', glow.toFixed(3));
      el.style.setProperty('--bob', still ? '0' : speaking ? '1.15' : '1');
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);

  const figure = (
    <div
      ref={root}
      className={`mascot ghost ${state}${interactive || onPress ? ' interactive' : ''}`}
      style={{ width: size, height: Math.round(size * 1.16) }}
      aria-hidden="true"
    >
      <img src={ghost} alt="" draggable={false} />
    </div>
  );

  if (!onPress && !interactive) return figure;
  return (
    <button type="button" className="mascot-hit" aria-label={label ?? 'Talk to Muxi'} onClick={onPress}>
      {figure}
    </button>
  );
}
