# OMUX Agent Web Console

The Vite + React + TypeScript frontend is located at the repository root (`index.html`,
`src/`, `package.json`, `vite.config.ts`) so the existing Vercel project `omux-agent`
builds with its detected `vite` framework preset and repo root.

## What it does

- Supabase Auth email/password sign-in and sign-up using `VITE_SUPABASE_URL` and
  `VITE_SUPABASE_ANON_KEY` (publishable key only).
- Reads the authenticated user's real `conversations`, `messages`, `tasks`, `agent_events`,
  and `model_usage` rows via Supabase RLS policies.
- Shows the declared Phase 5 capability contract and hard limitations; never presents
  unimplemented tools or autonomous actions as available.
- When `VITE_API_BASE_URL` points to the deployed FastAPI backend, sends messages to
  `POST /api/v1/agent/run` with the user's Supabase access token and shows the persisted
  response, run status, provider/model, and plan steps. Without a configured backend the
  composer is disabled with an honest notice — no simulated replies.

## Local development

```bash
npm install
cp .env.example .env  # set VITE_SUPABASE_ANON_KEY and optionally VITE_API_BASE_URL
npm run dev
npm run build
```

## Vercel

Project: `omux-agent`. Build: `npm run build` (`tsc --noEmit && vite build`), output `dist`.
Set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and (once the backend is deployed)
`VITE_API_BASE_URL` in Vercel project environment variables.
