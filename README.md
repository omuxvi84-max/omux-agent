# Muxi

Personal AI assistant by Omux VI, for web and Android: streaming chat, live voice you can interrupt, web search with sources, YouTube in the thread, files, memory, tasks, custom agents and a model picker.

![Muxi chat](docs/muxi-design.png)

- **App:** React, Vite, Capacitor (`src`, `android`)
- **Backend:** Supabase auth, Postgres, storage and realtime, plus the `muxi` and `muxi-speech` Edge Functions (`supabase`)
- **Models:** Auto-routes Groq, Gemini, OpenCode (free models), OpenRouter and NVIDIA. You can pin a working model in Settings. Gemini reads images and PDFs and runs live voice. Exa runs web search. YouTube Data API places videos in chat. Threat intel looks up public IPs, domains and URLs. Microsoft Edge voices read answers aloud, and the phone's own voice takes over if they are unavailable.

## Screens

| Screen | What it is |
| --- | --- |
| Splash / onboarding | First-run welcome, then personality |
| Sign in / register | Email, password strength, recovery |
| Chat | Sessions in the menu; New chat, notifications and Settings in the header |
| Settings | Profile, voice, **models**, personality, appearance, agents, memory, tasks, files, integrations, privacy, support, about |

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
| `npm run preview` | Serve the production build on port 4173 |
| `npm run test:ui` | The built app in Chrome against the real backend (`npm run preview` first) |

Public web: [https://omuxvi84-max.github.io/omux-agent/](https://omuxvi84-max.github.io/omux-agent/). Redeploy the site and a release APK from **Actions → Release**.

Release APK and signing: [docs/ANDROID.md](docs/ANDROID.md). Security: [docs/SECURITY.md](docs/SECURITY.md). Optional isolated workers: [docs/DISTRIBUTED_EXECUTION.md](docs/DISTRIBUTED_EXECUTION.md).
