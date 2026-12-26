// Cron worker. Invokes muxi/jobs-tick with the service role so due jobs run
// even when the user is not in the app. verify_jwt is off; the service role
// (or MUXI_CRON_SECRET) is required.

const env = (name: string) => Deno.env.get(name) ?? '';

Deno.serve(async (req) => {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-muxi-cron',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST' && req.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers });
  }
  const service = env('SUPABASE_SERVICE_ROLE_KEY');
  const cron = env('MUXI_CRON_SECRET');
  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  const headerCron = req.headers.get('x-muxi-cron') ?? '';
  const allowed = (service && token === service) || (cron && (token === cron || headerCron === cron));
  if (!allowed) return new Response(JSON.stringify({ error: 'Please sign in' }), { status: 401, headers });
  const base = env('SUPABASE_URL').replace(/\/$/, '');
  if (!base || !service) return new Response(JSON.stringify({ error: 'Jobs are not configured' }), { status: 503, headers });
  const res = await fetch(`${base}/functions/v1/muxi/jobs-tick`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${service}`,
      apikey: env('SUPABASE_ANON_KEY'),
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  return new Response(await res.text(), { status: res.status, headers });
});
