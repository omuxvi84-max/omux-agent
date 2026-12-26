import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const google = readFileSync('supabase/functions/muxi/google.ts', 'utf8')
  .replace(/^export async function /gm, 'async function ')
  .replace(/^export function /gm, 'function ');
const index = readFileSync('supabase/functions/muxi/index.ts', 'utf8');
for (const [name, path] of [['google', './google.ts'], ['registry', './registry.ts'], ['runtime', './runtime.ts']]) {
  if (!index.includes(`import * as ${name} from '${path}';`)) throw new Error(`expected ${name} import in muxi/index.ts`);
}

const registryFile = 'deploy/registry.ts';
const runtimeFile = 'deploy/runtime.bundle.ts';
const gatewayFile = 'deploy/muxi.gateway.ts';
const gatewayBundle = 'deploy/gateway.bundle.ts';
const clean = () => {
  for (const file of [registryFile, runtimeFile, gatewayBundle]) rmSync(file, { force: true });
};
const esbuild = (args) => {
  const result = spawnSync('npx', ['--yes', 'esbuild', ...args], { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || 'esbuild failed');
  }
};

clean();
try {
  writeFileSync(registryFile, readFileSync('supabase/functions/muxi/registry.ts', 'utf8'));
  esbuild([
    'supabase/functions/muxi/runtime.ts', '--bundle', '--format=esm', '--platform=neutral', '--legal-comments=none', `--outfile=${runtimeFile}`,
  ]);
  const source = index
    .replace(
      "import * as google from './google.ts';\n",
      `const google = (() => {\n${google}\nreturn { start, callback, status, disconnect, api };\n})();\n`,
    )
    .replace("import * as runtime from './runtime.ts';\n", "import * as runtime from './runtime.bundle.ts';\n")
    .replace(
      'if ((globalThis as any).Deno) (globalThis as any).Deno.serve(handler);\n',
      '// Deno.serve is registered by the Edge Function entrypoint.\n',
    );
  writeFileSync(gatewayFile, source);
  // Bundle once without minification so deploy/muxi.gateway.ts is self-contained
  // too, then produce the minified artifact used by the boot loader.
  esbuild([gatewayFile, '--bundle', '--format=esm', '--platform=neutral', '--legal-comments=none', `--outfile=${gatewayBundle}`]);
  renameSync(gatewayBundle, gatewayFile);
  esbuild([
    gatewayFile, '--bundle', '--minify', '--format=esm', '--platform=neutral', '--legal-comments=none', '--outfile=deploy/muxi.min.js',
  ]);
  const bundled = readFileSync(gatewayFile, 'utf8');
  const min = readFileSync('deploy/muxi.min.js', 'utf8');
  if (!min.includes(' as handler')) throw new Error('minified gateway is missing ` as handler` export');
  console.log(`bundled ${bundled.length} chars, minified ${min.length} chars`);
} finally {
  clean();
}
