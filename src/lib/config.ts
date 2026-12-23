// The anon key is public by design: every table is protected by row-level security.
// Provider keys live only in Supabase Edge Function secrets.
const env = (import.meta.env ?? {}) as Record<string, string | undefined>;

export const SUPABASE_URL = env.VITE_SUPABASE_URL || 'https://cfqztbkcjmvrainaxgrn.supabase.co';
export const SUPABASE_ANON_KEY = env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNmcXp0Ymtjam12cmFpbmF4Z3JuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc3NTk3ODUsImV4cCI6MjExMzMzNTc4NX0.OAlj3jfoPjca3oSPcBEAbhl-SAoO4QS-1niqczI24T0';
// Set VITE_GATEWAY_URL only to test a local gateway (npm run gateway).
export const GATEWAY_URL = env.VITE_GATEWAY_URL || `${SUPABASE_URL}/functions/v1/muxi`;
