# Omux Agent

Premium personal AI assistant for the Omux VI engineering team. Muxi combines real chat, live voice interaction, memory, tools, and multi-provider AI into one calm workspace.

## Run locally

```bash
npm install
cp .env.example .env
npm run dev:full
```

The browser runs on Vite and the API runs on port 8787. Add provider keys to `.env` only. The first release supports Groq as the primary provider with Gemini, NVIDIA, and OpenRouter fallbacks.
