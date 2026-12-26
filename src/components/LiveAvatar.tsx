import { useEffect, useRef } from 'react';
import type { LiveState } from '../lib/live';

const SRC = `${import.meta.env.BASE_URL}avatars/muxi-live.jpg`;

/** Live-stage character: the uploaded person, with breath, blink, lip-sync and moving arms. */
export default function LiveAvatar({ state, energy }: { state: LiveState; energy: () => number }) {
  const root = useRef<HTMLDivElement>(null);
  const live = useRef({ state, energy });
  live.current = { state, energy };

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const still = (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
      || document.documentElement.dataset.reduceMotion === 'true';
    let frame = 0;
    let mouth = 0;
    let arms = 0;
    let blink = 0;
    let nextBlink = 1400 + Math.random() * 1800;
    let before = performance.now();
    const ease = (from: number, to: number, speed: number, dt: number) => from + (to - from) * (1 - Math.exp(-dt * speed));
    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - before) / 1000);
      before = now;
      const { state: s, energy: read } = live.current;
      const speaking = s === 'speaking';
      const listening = s === 'listening';
      const t = now / 1000;
      const raw = still ? 0 : Math.min(1, speaking ? Math.max(0.18, read?.() ?? 0) : listening ? 0.04 : 0);
      const chatter = still || !speaking ? 0 : 0.12 * Math.abs(Math.sin(t * 22)) + 0.08 * Math.abs(Math.sin(t * 13.5));
      mouth = ease(mouth, Math.min(1, raw + chatter), raw + chatter > mouth ? 28 : 11, dt);
      const wave = speaking && !still ? 0.55 + 0.45 * Math.sin(t * 5.2) : listening ? 0.12 : 0.04;
      arms = ease(arms, wave, 7, dt);
      nextBlink -= dt * 1000;
      if (nextBlink <= 0) {
        blink = 1;
        nextBlink = 1800 + Math.random() * 3200;
      }
      blink = ease(blink, 0, 22, dt);
      const breath = still ? 0.35 : 0.5 + 0.5 * Math.sin(t * (speaking ? 2.2 : 1.35));
      el.style.setProperty('--mouth', mouth.toFixed(3));
      el.style.setProperty('--arms', arms.toFixed(3));
      el.style.setProperty('--blink', blink.toFixed(3));
      el.style.setProperty('--breath', breath.toFixed(3));
      el.dataset.talk = speaking ? '1' : '0';
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div ref={root} className={`live-avatar orb ${state}`} aria-hidden="true">
      <div className="live-figure">
        <img className="live-photo" src={SRC} alt="" draggable={false} />
        <img className="live-photo head" src={SRC} alt="" draggable={false} />
        <img className="live-photo limb left" src={SRC} alt="" draggable={false} />
        <img className="live-photo limb right" src={SRC} alt="" draggable={false} />
        <span className="live-lid left" />
        <span className="live-lid right" />
        <span className="live-mouth" />
      </div>
    </div>
  );
}
