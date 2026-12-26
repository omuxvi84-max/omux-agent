import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const google = readFileSync('supabase/functions/muxi/google.ts', 'utf8')
  .replace(/^export async function /gm, 'async function ')
  .replace(/^export function /gm, 'function ');
const index = readFileSync('supabase/functions/muxi/index.ts', 'utf8');
if (!index.includes("import * as google from './google.ts';")) {
  throw new Error('expected google import in muxi/index.ts');
}
if (!index.includes("import * as registry from './registry.ts';")) {
  throw new Error('expected registry import in muxi/index.ts');
}
writeFileSync('deploy/registry.ts', readFileSync('supabase/functions/muxi/registry.ts', 'utf8'));
const bundled = index
  .replace(
    "import * as google from './google.ts';\n",
    `const google = (() => {\n${google}\nreturn { start, callback, status, disconnect, api };\n})();\n`,
  )
  .replace(
    'if ((globalThis as any).Deno) (globalThis as any).Deno.serve(handler);\n',
    '// Deno.serve is registered by the Edge Function entrypoint.\n',
  );
writeFileSync('deploy/muxi.gateway.ts', bundled);

const minify = spawnSync('npx', [
  '--yes', 'esbuild', 'deploy/muxi.gateway.ts',
  '--bundle', '--minify', '--format=esm', '--platform=neutral', '--legal-comments=none',
  '--outfile=deploy/muxi.min.js',
], { encoding: 'utf8' });
if (minify.status !== 0) {
  process.stderr.write(minify.stderr || minify.stdout || 'esbuild failed');
  process.exit(minify.status ?? 1);
}
const min = readFileSync('deploy/muxi.min.js', 'utf8');
if (!min.includes(' as handler')) {
  throw new Error('minified gateway is missing ` as handler` export');
}
console.log(`bundled ${bundled.length} chars, minified ${min.length} chars`);
