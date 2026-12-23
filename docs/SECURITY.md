# Omux security baseline

The product uses Supabase Auth sessions, row-level security, private storage, and a server-side provider gateway.

1. Browser code only receives the Supabase anon/publishable key. Provider keys never enter the browser.
2. `/api/chat` and `/api/chat/stream` require a valid Supabase bearer token.
3. Gemini Live uses an authenticated server WebSocket proxy. The Gemini API key stays server-side.
4. User files are stored under `<user-id>/...` in the private `omux-user-files` bucket.
5. Tool execution is allowlisted. Tools marked `approval_required` must never run without a persisted user approval.
6. Approval rows are protected by user-scoped row-level security and are included in Supabase Realtime.
7. Chat and voice errors do not return provider secrets or raw credentials.
