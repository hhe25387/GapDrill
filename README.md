# GapDrill

GapDrill is a single-user progressive web app for practicing English interviews and GRE vocabulary. It turns recorded answers into feedback and schedules what to practice next.

## Features

- **Interview practice.** Generate a daily question and prep card, choose assisted or mock mode, record multiple takes, and submit one for evaluation.
- **Feedback and repeat scheduling.** Transcribe the selected take, score the answer against a rubric with quotes from the transcript, and generate separate advice and optional vocabulary suggestions. Schedule same-question repeats using validated scores and practice mode.
- **Personal memory.** Save notes and review information extracted from past answers. Relevant memories can personalize questions and coaching. Scoring uses the current answer and rubric.
- **GRE recall and daily progress.** Import a vocabulary list, practice due words with spaced repetition, and track daily goals and check-ins.
- **Installable app.** The service worker caches the app shell. Pending interview recordings can be kept on the device until upload is available.

## Architecture

| Path | Responsibility |
| --- | --- |
| `src/` | Vue 3, TypeScript, Pinia, Vue Router and IndexedDB for pending recordings |
| `api/` | Vercel HTTP functions for interview sessions, recordings and scheduled maintenance |
| `server/` | AI adapters, prompts, scoring and output validation, memory retrieval and scheduling |
| `shared/` | Domain types, schemas and rules shared by the browser and server |
| `supabase/` | Postgres migrations, RPCs, Auth and private recording storage with access policies |
| `tests/`, `eval/` | Vitest unit and database integration checks, Playwright flows and synthetic AI evaluations |

Anthropic handles question generation, scoring, coaching and memory extraction. OpenAI handles audio transcription. Fake providers support local development and automated checks.

## Run locally

Use Node.js 22.12 or newer from the Node 22 release line and a running Docker-compatible runtime.

```bash
npm ci
npm run db:start
npx tsx scripts/local-env.ts
npx tsx scripts/import-gre.ts data/gre-sample.csv --env .env.development.local
```

Add `LLM_PROVIDER=fake` and `TRANSCRIBER=fake` to `.env.development.local`, then run `npm run dev`. Open the local URL printed by Vite and create a throwaway account. Re-running the environment helper replaces that local file, so add the fake-provider settings again if needed.

```bash
npm test
npm run build
npm run test:int
npx playwright install chromium
npm run test:e2e
```

The integration and browser suites expect the local Supabase stack. See [deployment and data handling](docs/deploy.md) for environment variables and hosting. See [the contributor guide](AGENTS.md) for documentation, local setup, testing and privacy requirements.
