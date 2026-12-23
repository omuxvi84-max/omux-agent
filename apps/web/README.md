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

Project: `omux-agent` (`https://omux-agent.vercel.app`), framework `vite`, output `dist`.
Because the Vercel GitHub integration currently has automatic deployments disabled, the
live deployment was created from uploaded source files; its install command uses a
`package.json` fallback when one is absent, and its build command is `npx vite build`.
Git-based deployments use the committed `package.json` (`npm run build` runs
`tsc --noEmit && vite build`).

Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (already configured) and, once the
FastAPI backend is deployed with at least one AI provider key, `VITE_API_BASE_URL` to
enable the live agent composer.
