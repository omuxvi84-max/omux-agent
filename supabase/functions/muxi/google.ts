type Json = Record<string, any>;
type Ctx = { token: string; userId: string; email: string };
const env = (name: string): string => {
  const g = globalThis as any;
  return ((g.Deno ? g.Deno.env.get(name) : g.process?.env?.[name]) ?? '').trim();
};
const base = () => env('SUPABASE_URL');
const adminHeaders = () => ({ apikey: env('SUPABASE_SERVICE_ROLE_KEY'), Authorization: `Bearer ${env('SUPABASE_SERVICE_ROLE_KEY')}`, 'Content-Type': 'application/json' });
const b64 = (bytes: Uint8Array) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64 = (value: string) => { const s = value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4); const raw = atob(s); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };
const hash = async (value: string) => b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
async function key() { return crypto.subtle.importKey('raw', unb64(env('GOOGLE_TOKEN_ENCRYPTION_KEY')), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']); }
async function seal(value: string) { const iv = crypto.getRandomValues(new Uint8Array(12)); const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(), new TextEncoder().encode(value))); const all = new Uint8Array(iv.length + data.length); all.set(iv); all.set(data, iv.length); return b64(all); }
async function open(value: string) { const all = unb64(value); const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, await key(), all.slice(12)); return new TextDecoder().decode(text); }
const asList = (v: unknown): any[] => Array.isArray(v) ? v : [];
async function admin(path: string, method = 'GET', body?: unknown) {
  const res = await fetch(`${base()}/rest/v1/${path}`, { method, headers: { ...adminHeaders(), ...(method === 'GET' ? {} : { Prefer: 'return=representation' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) throw new Error(`Google storage returned ${res.status}`);
  if (res.status === 204) return [];
  try { return await res.json(); } catch { return []; }
}
const redirectUri = (req: Request) => `${new URL(req.url).origin}/functions/v1/muxi/google-callback`;
const KNOWN_ORIGINS = [
  'https://localhost', 'capacitor://localhost', 'http://localhost',
  'http://localhost:5173', 'http://localhost:4173', 'http://127.0.0.1:5173', 'http://127.0.0.1:4173',
  'https://omuxvi84-max.github.io', 'https://omux-agent.vercel.app',
];
function allowedOrigins(): Set<string> {
  const configured = env('APP_ORIGIN').split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);
  return new Set([...configured, ...KNOWN_ORIGINS]);
}
const appOrigin = () => env('APP_ORIGIN').split(',')[0].trim().replace(/\/$/, '');
function packedOrigin(req: Request): string {
  const origin = (req.headers.get('origin') ?? '').trim().replace(/\/$/, '');
  if (!origin) return '';
  if (allowedOrigins().has(origin)) return origin;
  try {
    const u = new URL(origin);
    const host = u.hostname;
    if (host === 'localhost' || host === '127.0.0.1' || host === '10.0.2.2' || host.endsWith('.localhost')) return origin;
    if (u.protocol === 'capacitor:' || u.protocol === 'ionic:') return origin;
  } catch { /* ignore */ }
  return '';
}
const scopes = ['openid', 'email', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send', 'https://www.googleapis.com/auth/drive.readonly', 'https://www.googleapis.com/auth/spreadsheets.readonly'];

export async function start(req: Request, ctx: Ctx) {
  const home = packedOrigin(req);
  const state = home ? `${b64(crypto.getRandomValues(new Uint8Array(24)))}.${b64(new TextEncoder().encode(home))}` : b64(crypto.getRandomValues(new Uint8Array(32)));
  await admin('google_oauth_states', 'POST', { state_hash: await hash(state), user_id: ctx.userId, redirect_uri: redirectUri(req), expires_at: new Date(Date.now() + 10 * 60_000).toISOString() });
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', env('GOOGLE_CLIENT_ID'));
  url.searchParams.set('redirect_uri', redirectUri(req));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('scope', scopes.join(' '));
  url.searchParams.set('state', state);
  return { url: url.toString() };
}

async function saveConnection(userId: string, payload: Json) {
  const existing = asList(await admin(`google_connections?user_id=eq.${userId}&select=user_id`));
  if (existing[0]) return admin(`google_connections?user_id=eq.${userId}`, 'PATCH', { ...payload, updated_at: new Date().toISOString() });
  return admin('google_connections', 'POST', { user_id: userId, ...payload });
}

export async function callback(req: Request) {
  const query = new URL(req.url).searchParams;
  const state = query.get('state') || '';
  const code = query.get('code') || '';
  if (!state || !code) return new Response('Google connection was cancelled.', { status: 400 });
  const rows = asList(await admin(`google_oauth_states?state_hash=eq.${encodeURIComponent(await hash(state))}&expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=user_id,redirect_uri`));
  if (!rows[0]) return new Response('This Google connection link has expired.', { status: 400 });
  await admin(`google_oauth_states?state_hash=eq.${encodeURIComponent(await hash(state))}`, 'DELETE');
  const body = new URLSearchParams({ code, client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'), redirect_uri: rows[0].redirect_uri, grant_type: 'authorization_code' });
  const tokenRes = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  if (!tokenRes.ok) return new Response('Google authorization could not be completed.', { status: 502 });
  const token = await tokenRes.json();
  const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${token.access_token}` } });
  const info = infoRes.ok ? await infoRes.json() : {};
  await saveConnection(rows[0].user_id, {
    access_token: await seal(token.access_token),
    refresh_token: token.refresh_token ? await seal(token.refresh_token) : null,
    expires_at: new Date(Date.now() + Number(token.expires_in || 3600) * 1000).toISOString(),
    scopes,
    email: info.email || '',
  });
  let home = '';
  const packed = state.split('.')[1];
  if (packed) {
    try { home = new TextDecoder().decode(unb64(packed)).trim().replace(/\/$/, ''); } catch { home = ''; }
  }
  if (!allowedOrigins().has(home)) home = appOrigin() || new URL(rows[0].redirect_uri).origin;
  return Response.redirect(`${home}?google=connected`, 303);
}

async function access(ctx: Ctx) {
  const rows = asList(await admin(`google_connections?user_id=eq.${ctx.userId}&select=*`));
  const row = rows[0];
  if (!row) throw new Error('Google is not connected yet.');
  if (Date.parse(row.expires_at) < Date.now() + 60_000) {
    if (!row.refresh_token) throw new Error('Google authorization expired. Connect it again.');
    const refresh = await open(row.refresh_token);
    const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET'), refresh_token: refresh, grant_type: 'refresh_token' }) });
    if (!res.ok) throw new Error('Google authorization expired. Connect it again.');
    const token = await res.json();
    row.access_token = await seal(token.access_token);
    row.expires_at = new Date(Date.now() + Number(token.expires_in || 3600) * 1000).toISOString();
    await admin(`google_connections?user_id=eq.${ctx.userId}`, 'PATCH', { access_token: row.access_token, expires_at: row.expires_at, updated_at: new Date().toISOString() });
  }
  return open(row.access_token);
}

export async function status(ctx: Ctx) {
  const rows = asList(await admin(`google_connections?user_id=eq.${ctx.userId}&select=email,scopes,expires_at,updated_at`));
  return { connected: Boolean(rows[0]), connection: rows[0] || null };
}

export async function disconnect(ctx: Ctx) {
  const rows = asList(await admin(`google_connections?user_id=eq.${ctx.userId}&select=access_token,refresh_token`));
  const sealed = rows[0]?.refresh_token || rows[0]?.access_token;
  if (sealed) {
    try {
      await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: await open(sealed) }) });
    } catch { /* token already invalid */ }
  }
  await admin(`google_connections?user_id=eq.${ctx.userId}`, 'DELETE');
  return { connected: false, connection: null };
}

export async function api(ctx: Ctx, service: 'calendar' | 'gmail' | 'drive' | 'sheets', query = '') {
  const token = await access(ctx);
  const paths = {
    calendar: `https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=25&singleEvents=true&orderBy=startTime${query}`,
    gmail: `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=25${query}`,
    drive: `https://www.googleapis.com/drive/v3/files?pageSize=25&orderBy=modifiedTime desc&fields=files(id,name,mimeType,modifiedTime,webViewLink)${query}`,
    sheets: `https://sheets.googleapis.com/v4/spreadsheets${query}`,
  };
  const res = await fetch(paths[service], { headers: { Authorization: `Bearer ${token}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Google ${service} returned ${res.status}`);
  return data;
}
