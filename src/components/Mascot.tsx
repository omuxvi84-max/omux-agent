import { useEffect, useId, useRef } from 'react';
import type { LiveState } from '../lib/live';

export type MascotState = LiveState | 'idle' | 'thinking';

type Props = {
  size?: number;
  state?: MascotState;
  energy?: () => number;
  interactive?: boolean;
  label?: string;
  onPress?: () => void;
};

/** Original Muxi companion: floats, blinks, and opens its mouth with the live voice. */
export default function Mascot({ size = 180, state = 'idle', energy, interactive, label, onPress }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const uid = useId().replace(/:/g, '');
  const live = useRef({ state, energy });
  live.current = { state, energy };

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    let mouth = 0;
    let glow = 0.35;
    let before = performance.now();
    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - before) / 1000);
      before = now;
      const { state: s, energy: read } = live.current;
      const speaking = s === 'speaking';
      const listening = s === 'listening';
      const target = still ? 0 : Math.min(1, speaking ? Math.max(0.18, read?.() ?? 0) : listening ? 0.08 : s === 'thinking' ? 0.12 : 0);
      const ease = (from: number, to: number, speed: number) => from + (to - from) * (1 - Math.exp(-dt * speed));
      mouth = ease(mouth, target, target > mouth ? 22 : 8);
      glow = ease(glow, speaking ? 0.9 : listening ? 0.7 : s === 'connecting' || s === 'reconnecting' ? 0.55 : 0.4, 4);
      el.style.setProperty('--mouth', mouth.toFixed(3));
      el.style.setProperty('--glow', glow.toFixed(3));
      el.style.setProperty('--bob', still ? '0' : speaking ? (0.6 + mouth).toFixed(3) : '1');
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);

  const figure = (
    <div
      ref={root}
      className={`mascot ${state}${interactive || onPress ? ' interactive' : ''}`}
      style={{ width: size, height: Math.round(size * 1.22) }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 200 244" fill="none">
        <defs>
          <radialGradient id={`${uid}-aura`} cx="50%" cy="42%" r="55%">
            <stop offset="0%" stopColor="#9db0ff" stopOpacity="0.55" />
            <stop offset="70%" stopColor="#7c5cf6" stopOpacity="0.12" />
            <stop offset="100%" stopColor="#7c5cf6" stopOpacity="0" />
          </radialGradient>
          <linearGradient id={`${uid}-body`} x1="40" y1="40" x2="170" y2="220">
            <stop offset="0%" stopColor="#f7f4ff" />
            <stop offset="55%" stopColor="#e4e8ff" />
            <stop offset="100%" stopColor="#c9d2ff" />
          </linearGradient>
          <linearGradient id={`${uid}-shine`} x1="70" y1="30" x2="130" y2="120">
            <stop offset="0%" stopColor="#fff" stopOpacity="0.7" />
            <stop offset="100%" stopColor="#fff" stopOpacity="0" />
          </linearGradient>
        </defs>
        <ellipse className="aura" cx="100" cy="118" rx="88" ry="92" fill={`url(#${uid}-aura)`} />
        <ellipse cx="100" cy="148" rx="58" ry="70" fill={`url(#${uid}-body)`} />
        <ellipse cx="100" cy="78" rx="46" ry="44" fill={`url(#${uid}-body)`} />
        <ellipse cx="100" cy="70" rx="28" ry="18" fill={`url(#${uid}-shine)`} />
        <path d="M100 38 V16" stroke="#c5ceff" strokeWidth="4" strokeLinecap="round" />
        <circle className="spark" cx="100" cy="12" r="6" fill="currentColor" />
        <ellipse className="blush" cx="74" cy="86" rx="7" ry="4" />
        <ellipse className="blush" cx="126" cy="86" rx="7" ry="4" />
        <g className="eyes">
          <ellipse className="eye" cx="84" cy="76" rx="6.5" ry="8" />
          <ellipse className="eye" cx="116" cy="76" rx="6.5" ry="8" />
          <ellipse className="glint" cx="82" cy="73" rx="2" ry="2.4" />
          <ellipse className="glint" cx="114" cy="73" rx="2" ry="2.4" />
        </g>
        <ellipse className="mouth" cx="100" cy="98" rx="11" ry="2" />
        <path className="arm left" d="M48 150 C 28 168, 34 196, 58 188" stroke="#d5dbff" strokeWidth="14" strokeLinecap="round" />
        <path className="arm right" d="M152 150 C 172 168, 166 196, 142 188" stroke="#d5dbff" strokeWidth="14" strokeLinecap="round" />
      </svg>
    </div>
  );

  if (!onPress) return figure;
  return <button type="button" className="mascot-hit" aria-label={label ?? 'Talk to Muxi'} onClick={onPress}>{figure}</button>;
}
