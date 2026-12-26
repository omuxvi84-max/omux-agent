// Edge Function entrypoint. Answers CORS preflight immediately, then loads the
// minified gateway. The mangled export name changes every minify, so we only
// require ` as handler` — pinning `Tt as handler` took chat down.
const SRC = [
  'https://cdn.jsdelivr.net/gh/omuxvi84-max/omux-agent@2009b9f65108eccc4b5702d35239597e10b73d09/deploy/muxi.min.js',
  'https://raw.githubusercontent.com/omuxvi84-max/omux-agent/2009b9f65108eccc4b5702d35239597e10b73d09/deploy/muxi.min.js',
  'https://cdn.jsdelivr.net/gh/omuxvi84-max/omux-agent@eeaa843f800d7188bf6685ab9489470892c093e3/deploy/muxi.min.js',
  'https://raw.githubusercontent.com/omuxvi84-max/omux-agent/eeaa843f800d7188bf6685ab9489470892c093e3/deploy/muxi.min.js',
];

function cors(req: Request): Record<string, string> {
  const origin = (req.headers.get('origin') ?? '').trim().replace(/\/$/, '');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

let handler: ((req: Request) => Response | Promise<Response>) | undefined;

async function load() {
  if (handler) return handler;
  let last = 'gateway source missing';
  for (const url of SRC) {
    try {
      const res = await fetch(url);
      if (!res.ok) { last = `${url} ${res.status}`; continue; }
      const code = await res.text();
      if (!code.includes(' as handler')) { last = `${url} no handler export`; continue; }
      const mod = await import(`data:application/javascript;base64,${btoa(code)}`);
      if (typeof mod.handler !== 'function') { last = `${url} handler is not a function`; continue; }
      handler = mod.handler;
      return handler;
    } catch (e) {
      last = `${url} ${e instanceof Error ? e.message : e}`;
    }
  }
  throw new Error(last);
}

Deno.serve(async (req) => {
  const headers = cors(req);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  try {
    return await (await load())(req);
  } catch {
    return new Response(JSON.stringify({ error: 'Muxi is starting up. Please try again.' }), { status: 503, headers });
  }
});
