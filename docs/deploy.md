# Deploy GapDrill

GapDrill is designed for a single owner. Provision a Supabase project and a Vercel project you control. Use a separate environment for tests and previews.

## Supabase

1. Link the CLI to your own Supabase project with `npx supabase link --project-ref <your-project-ref>`.
2. Apply the schema with `npx supabase db push --linked`. Back up the existing database and recording storage before an upgrade. Review migration order and frontend compatibility before switching traffic.
3. Create the owner account under **Authentication → Users** and disable open sign-ups. Authenticated users can read the shared GRE word list.
4. Optionally import your own list. Use the columns in [the synthetic sample](../data/gre-sample.csv). With the target URL and service role key in a git-ignored env file, run `npx tsx scripts/import-gre.ts private/gre-words.csv --env <env-file>`. The importer upserts on the word and reports invalid rows.

## Vercel

Import the repository as a Vite project. Set environment values from your own provider dashboards. [.env.example](../.env.example) documents the supported names.

| Setting | Purpose |
| --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Browser configuration for Supabase. Access depends on the database and storage policies. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-side credential for recording cleanup. Keep it out of Vite-prefixed variables and client bundles. |
| `ANTHROPIC_API_KEY`, `LLM_PROVIDER` | Question generation, scoring, coaching and memory. Use `anthropic` or leave the provider unset for real calls. |
| `OPENAI_API_KEY`, `TRANSCRIBER` | Audio transcription. Use `openai` or leave the transcriber unset for real calls. |
| `CRON_SECRET` | Shared secret for the daily maintenance route. |
| `LLM_MODEL_SCORING`, `LLM_MODEL_LIGHT` | Optional model overrides. |

Use a deployment configuration that supports the function durations in [vercel.json](../vercel.json). On a test project, verify sign-in, daily practice, upload and playback, transcription, scoring, and an authenticated cron invocation. The daily job deletes eligible unselected takes from submitted practices after seven days and orphaned recordings after 24 hours. Check the installed PWA on the intended device, including microphone permission and recovery after losing connectivity.

## Data handling

Real transcription sends the selected recording to OpenAI. Interview generation and coaching can send relevant profile, transcript and memory context to Anthropic. Use synthetic examples for demos, tests and evaluation output that will be shared. Keep actual account records, recordings, transcripts, word lists, exports and provider credentials in your service accounts or ignored local storage.

The checked-in Supabase `project_id` identifies the existing local Docker stack. Changing it can put an existing checkout on a different set of local volumes. Hosted services are selected by their own project configuration.
