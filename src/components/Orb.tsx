import { useEffect, useRef } from 'react';
import type { LiveState } from '../lib/live';

const VERTEX = 'attribute vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';
// A drop of light: slow layered noise folds the surface, and the voice drives how far it moves.
const FRAGMENT = `precision highp float;
uniform vec2 size; uniform float time, energy, awake, muxi;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float v = 0., a = .5; for (int i = 0; i < 4; i++) { v += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= .5; } return v; }
void main() {
  vec2 uv = (gl_FragCoord.xy * 2. - size) / min(size.x, size.y);
  float r = length(uv);
  vec2 dir = uv / max(r, .001);
  float edge = .6 + .05 * awake + (noise(dir * 1.3 + time * .5) - .5) * (.05 + .26 * energy) + (noise(dir * 2.6 - time * .7) - .5) * .08 * energy + energy * .07;
  float d = r / edge;
  vec2 q = uv * 1.5 / edge;
  float w = fbm(q + vec2(time * .16, -time * .11));
  float f = fbm(q * 1.3 + 2.2 * w + vec2(-time * .13, time * .2) + energy * .6);
  vec3 cold = mix(vec3(.26, .40, 1.), vec3(.66, .82, 1.), smoothstep(.25, .75, f));
  vec3 warm = mix(vec3(.52, .28, .96), vec3(1., .70, .90), smoothstep(.3, .8, f));
  vec3 c = mix(cold, warm, clamp(smoothstep(.35, .8, w) * .8 + muxi * .3 - .1 + uv.y * -.2, 0., 1.));
  float z = sqrt(max(0., 1. - d * d));
  c *= .74 + .4 * z;
  c += pow(max(0., dot(normalize(vec3(uv / edge, z + .001)), normalize(vec3(-.45, .62, .64)))), 14.) * .5;
  c += pow(1. - z, 3.) * vec3(.35, .45, .9) * .55;
  float body = 1. - smoothstep(.985, 1.015, d);
  float glow = exp(-max(0., d - 1.) * (6. - 2.5 * energy)) * (.20 + .45 * energy) * awake * (1. - smoothstep(.8, 1., r));
  float a = max(body, glow);
  gl_FragColor = vec4(mix(mix(vec3(.38, .48, 1.), vec3(.74, .46, 1.), muxi), c, body) * a, a) * (.45 + .55 * awake);
}`;

/** The living centre of the voice screen. Falls back to the CSS circle behind it without WebGL. */
export default function Orb({ state, energy }: { state: LiveState; energy: () => number }) {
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
    const at = Object.fromEntries(['size', 'time', 'energy', 'awake', 'muxi'].map((n) => [n, gl.getUniformLocation(program, n)]));
    // Soft shapes need no more than 1.5x, which keeps cheap phones cool.
    el.width = el.height = Math.round(el.clientWidth * Math.min(1.5, devicePixelRatio));
    gl.viewport(0, 0, el.width, el.height);
    gl.uniform2f(at.size, el.width, el.height);
    if (el.parentElement) el.parentElement.dataset.drawn = '';
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    let [time, e, awake, muxi, before, frame] = [4, 0, 0, 0, performance.now(), 0];
    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - before) / 1000);
      before = now;
      const { state: s, energy: read } = live.current;
      const on = s === 'listening' || s === 'speaking';
      const target = still || !on ? 0 : read();
      const ease = (from: number, to: number, speed: number) => from + (to - from) * (1 - Math.exp(-dt * speed));
      e = ease(e, target, target > e ? 18 : 5); // quick to rise, slow to settle
      awake = ease(awake, on ? 1 : 0, 4);
      muxi = ease(muxi, s === 'speaking' ? 1 : 0, 3);
      if (!still) time += dt * (0.6 + 1.6 * e);
      gl.uniform1f(at.time, time); gl.uniform1f(at.energy, e); gl.uniform1f(at.awake, awake); gl.uniform1f(at.muxi, muxi);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);
  return <div className={`orb ${state}`} aria-hidden="true"><canvas ref={canvas} /></div>;
}
