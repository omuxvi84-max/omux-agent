import { useEffect, useRef } from 'react';
import type { LiveState } from '../lib/live';

export type OrbState = LiveState | 'idle' | 'thinking';

const VERTEX = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';
// Iridescent companion: magenta / cyan / violet film on a dark sphere.
// Listening tightens and rings; speaking folds the surface with the voice.
const FRAGMENT = `precision highp float;
uniform vec2 size; uniform float time, energy, awake, muxi, listen;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float v = 0., a = .5; for (int i = 0; i < 5; i++) { v += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 13.1; a *= .5; } return v; }
void main() {
  vec2 uv = (gl_FragCoord.xy * 2. - size) / min(size.x, size.y);
  float r = length(uv);
  float rad = .70 + .05 * energy + .02 * listen;
  float d = r / rad;
  float z = sqrt(max(0., 1. - min(1., d * d)));
  vec3 n = normalize(vec3(uv / max(rad, .001), z + .001));
  float spin = time * (.18 + 1.4 * energy + .35 * listen);
  float cs = cos(spin), sn = sin(spin);
  vec2 q = mat2(cs, -sn, sn, cs) * n.xy * (1.55 + .7 * energy);
  float w = fbm(q + vec2(time * .12, -time * .09));
  float f = fbm(q * 1.35 + 2.4 * w + vec2(-time * .1, time * .16));
  vec3 cyan = vec3(.25, .94, 1.);
  vec3 mag = vec3(1., .28, .72);
  vec3 vio = vec3(.48, .32, 1.);
  vec3 gold = vec3(1., .74, .38);
  vec3 c = mix(cyan, mag, smoothstep(.15, .85, f));
  c = mix(c, vio, smoothstep(.2, .9, .5 + .5 * n.y) * .65);
  c = mix(c, gold, muxi * smoothstep(.45, 1., f) * .7);
  c = mix(c, cyan, listen * .4);
  vec3 light = normalize(vec3(-.42, .58, .7));
  float diff = pow(max(0., dot(n, light)), .85);
  float spec = pow(max(0., dot(reflect(-light, n), vec3(0, 0, 1))), 22.) * (.45 + .4 * energy);
  c = c * (.28 + .55 * z + .7 * diff) + spec * mix(cyan, mag, muxi);
  float body = 1. - smoothstep(.978, 1.02, d);
  float glow = exp(-max(0., d - 1.) * (5.8 - 2.4 * energy)) * (.18 + .55 * energy + .22 * listen);
  float ring = listen * (smoothstep(.035, 0., abs(d - (1.1 + .07 * sin(time * 2.8)))) + .45 * smoothstep(.05, 0., abs(d - (1.22 + .05 * sin(time * 2.1 + 1.2)))));
  float a = max(body, max(glow, ring * .85));
  gl_FragColor = vec4(c * a, a) * (.42 + .58 * awake);
}`;

type Props = {
  state?: OrbState;
  energy?: () => number;
  size?: number;
};

/** Living gradient orb. Idle it breathes; listening it rings; speaking it folds with the voice. */
export default function Orb({ state = 'idle', energy, size }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef({ state, energy });
  live.current = { state, energy };

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const gl = el.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!gl) return;
    const program = gl.createProgram()!;
    for (const [type, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.bindAttribLocation(program, 0, 'p');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const at = Object.fromEntries(['size', 'time', 'energy', 'awake', 'muxi', 'listen'].map((n) => [n, gl.getUniformLocation(program, n)]));
    const fit = () => {
      const px = Math.round(Math.max(64, el.clientWidth) * Math.min(1.5, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1));
      if (el.width === px) return;
      el.width = el.height = px;
      gl.viewport(0, 0, px, px);
      gl.uniform2f(at.size, px, px);
    };
    fit();
    if (el.parentElement) el.parentElement.dataset.drawn = '';
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    let [time, e, awake, muxi, listen, before, frame] = [2.4, 0.08, 0.7, 0, 0, performance.now(), 0];
    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - before) / 1000);
      before = now;
      fit();
      const { state: s, energy: read } = live.current;
      const speaking = s === 'speaking';
      const listening = s === 'listening';
      const liveVoice = speaking || listening;
      const breath = still ? 0 : 0.06 + 0.05 * Math.sin(now / 1400);
      const target = still ? 0 : liveVoice ? Math.min(1, (read?.() ?? 0) + (speaking ? 0.12 : 0.04)) : breath;
      const ease = (from: number, to: number, speed: number) => from + (to - from) * (1 - Math.exp(-dt * speed));
      e = ease(e, target, target > e ? 16 : 4);
      awake = ease(awake, s === 'closed' ? 0.35 : s === 'connecting' || s === 'reconnecting' ? 0.55 : 1, 4);
      muxi = ease(muxi, speaking ? 1 : 0, 3);
      listen = ease(listen, listening ? 1 : 0, 4);
      if (!still) time += dt * (0.55 + 1.8 * e + 0.4 * listen);
      gl.uniform1f(at.time, time);
      gl.uniform1f(at.energy, e);
      gl.uniform1f(at.awake, awake);
      gl.uniform1f(at.muxi, muxi);
      gl.uniform1f(at.listen, listen);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div
      className={`orb ${state}`}
      aria-hidden="true"
      style={size ? { width: size, height: size, ['--orb-size' as string]: `${size}px` } : undefined}
    >
      <canvas ref={canvas} />
    </div>
  );
}
