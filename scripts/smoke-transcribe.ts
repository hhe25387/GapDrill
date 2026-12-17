// Real Whisper check on one real recording before the Plan 2b deploy (docs/deploy.md, Plan 2b step 4b).
//   npx tsx scripts/smoke-transcribe.ts <recording.m4a|.webm|.mp3|.ogg|.wav>
// Uses the production transcriber (whisper-1, English). Reads OPENAI_API_KEY from the environment or .env.local;
// never prints the key, never touches a database. Prints the word count, quality numbers and the first words.
import { existsSync, readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { openaiTranscriber } from '../server/ai/transcriber'
import { runStep } from '../server/ai/retry'

const MIME: Record<string, string> = { '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.webm': 'audio/webm', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav' }
const file = process.argv[2]
const mime = file ? MIME[extname(file).toLowerCase()] : undefined
if (!file || !existsSync(file) || !mime) {
  console.error('Usage: npx tsx scripts/smoke-transcribe.ts <recording.m4a|.webm|.mp3|.ogg|.wav>')
  process.exit(1)
}
if (!process.env.OPENAI_API_KEY && existsSync('.env.local')) process.loadEnvFile('.env.local')
if (!process.env.OPENAI_API_KEY) { console.error('Set OPENAI_API_KEY in .env.local.'); process.exit(1) }

const started = Date.now()
try {
  const t = await runStep((ms) => openaiTranscriber().transcribe(new Blob([readFileSync(file)], { type: mime }), mime, ms))
  const words = t.text.split(/\s+/).filter(Boolean)
  console.log(`ok in ${((Date.now() - started) / 1000).toFixed(1)} s: ${words.length} words, ${t.durationS.toFixed(1)} s audio, ` +
    `avg_logprob ${t.avgLogprob?.toFixed(2)}, no_speech ${t.noSpeechProb?.toFixed(2)}`)
  console.log(`starts: ${words.slice(0, 20).join(' ')}…`)
} catch (e) {
  console.error(`failed: ${(e as { kind?: string }).kind ?? 'error'} — ${(e as Error).message}`)
  process.exit(1)
}
