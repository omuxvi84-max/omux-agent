# OMUX Agent Web Console

The Vite + React + TypeScript frontend is located at the repository root (`index.html`,
`src/`, `package.json`, `vite.config.ts`) so the existing Vercel project `omux-agent`
builds with its detected `vite` framework preset and repo root.

## What it does

- Supabase Auth email/password sign-in and sign-up using `VITE_SUPABASE_URL` and
  `VITE_SUPABASE_ANON_KEY` (publishable key only).
- Reads the authenticated user's real `conversations`, `messages`, `tasks`, `agent_events`,
  `approvals`, and `memories` rows via Supabase RLS policies.
- Streams responses from the live Supabase Edge Function `chat` gateway over Server-Sent
  Events (`POST /chat`), sending the user's Supabase access token. `VITE_API_BASE_URL` is
  set to `https://cfqztbkcjmvrainaxgrn.supabase.co/functions/v1` in Vercel; the Edge
  Function uses the existing Supabase secrets (`OMUX_LLM_*`, provider and integration keys).
- Displays live tool chips, staged actions with Approve/Reject controls, saved memories
  with delete, conversation history, and account data counts.
- Shows the declared Phase 6 capability contract and hard limitations; never presents
  unimplemented tools, outbound delivery, or autonomous actions as available. Without
  `VITE_API_BASE_URL` the composer is disabled — no simulated replies.

## Local development

```bash
npm install
cp .env.example .env  # set VITE_SUPABASE_ANON_KEY; VITE_API_BASE_URL defaults to the live gateway
npm run dev
npm run build
```

## Vercel

Project: `omux-agent` (`https://omux-agent.vercel.app`), framework `vite`, output `dist`.
Because the Vercel GitHub integration currently has automatic deployments disabled, the
live deployment was created from uploaded source files; its install command uses a
`package.json` fallback when one is absent, and its build command is `npx vite build`.
Git-based deployments use the committed `package.json` (`npm run build` runs
`tsc --noEmit && vite build`).

Required environment variables on Vercel: `VITE_SUPABASE_URL`,
`VITE_SUPABASE_ANON_KEY`, and `VITE_API_BASE_URL`. Provider API keys are not needed in
Vercel because model calls run inside the Supabase Edge Function using its secrets.
