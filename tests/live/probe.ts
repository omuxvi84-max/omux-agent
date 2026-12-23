import { SUPABASE_ANON_KEY, SUPABASE_URL } from '../../src/lib/config';
const r = await fetch(`${SUPABASE_URL}/functions/v1/muxi-probe`, { headers: { Authorization: `Bearer ${SUPABASE_ANON_KEY}` } });
console.log(`::notice title=Probe::${r.status} ${JSON.stringify(await r.json(), null, 1).replace(/%/g, '%25').replace(/\n/g, '%0A')}`);
