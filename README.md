# Muxi

Personal AI assistant by Omux VI, for web and Android: streaming chat, live voice you can interrupt, web search with sources, files, memory, tasks and custom agents.

- **App:** React, Vite, Capacitor (`src`, `android`)
- **Backend:** Supabase auth, Postgres, storage and realtime, plus the `muxi` and `muxi-speech` Edge Functions (`supabase`)
- **Models:** Groq first, then Gemini, OpenRouter and NVIDIA. Gemini reads images and PDFs and runs live voice. Exa runs web search. Microsoft Edge voices read answers aloud, and the phone's own voice takes over if they are unavailable.

## Run locally

Needs Node 24.

```bash
npm ci
npm run dev
```

The app uses the hosted backend by default. To work on the gateway, copy `.env.example` to `.env`, fill in the keys, set `VITE_GATEWAY_URL` and run `npm run dev:full`.

## Check

| Command | What it does |
| --- | --- |
| `npm run typecheck` / `npm test` | Types and unit tests |
| `npm run test:live` | Real backend and providers, with throwaway accounts |
| `npm run test:ui` | The built app in Chrome against the real backend (`npx vite preview` first) |

Release APK and signing: [docs/ANDROID.md](docs/ANDROID.md). Security: [docs/SECURITY.md](docs/SECURITY.md).
