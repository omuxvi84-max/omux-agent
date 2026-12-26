import { useEffect, useRef } from 'react';
import type { LiveState } from '../lib/live';

export type OrbState = LiveState | 'idle' | 'thinking';

const SRC = `${import.meta.env.BASE_URL}voice-orb.gif`;

type Props = {
  state?: OrbState;
  energy?: () => number;
  size?: number;
};

/** Live-voice orb: the number sphere, reacting to listen and speak. */
export default function Orb({ state = 'idle', energy, size }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const live = useRef({ state, energy });
  live.current = { state, energy };

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    let e = 0;
    let before = performance.now();
    let frame = 0;
    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - before) / 1000);
      before = now;
      const { state: s, energy: read } = live.current;
      const speaking = s === 'speaking';
      const listening = s === 'listening';
      const target = still ? 0 : speaking ? Math.min(1, Math.max(0.18, read?.() ?? 0)) : listening ? 0.22 : 0.06;
      e += (target - e) * (1 - Math.exp(-dt * (target > e ? 14 : 5)));
      el.style.setProperty('--energy', e.toFixed(3));
      el.dataset.drawn = '';
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div
      ref={root}
      className={`orb digits ${state}`}
      aria-hidden="true"
      style={size ? { width: size, height: size, ['--orb-size' as string]: `${size}px` } : undefined}
    >
      <img src={SRC} alt="" draggable={false} />
    </div>
  );
}
