import OpenAI, { APIError, toFile } from 'openai'
import { extForMime } from '../../shared/interview.js'
import { AiError, classify } from './errors.js'

export type Transcript = {
  text: string
  words: { word: string; start: number; end: number }[]
  durationS: number
  avgLogprob: number | null
  noSpeechProb: number | null
  transcriberId: string
}

/** The only way server code turns a recording into text (spec §6.6 step 2). */
export interface Transcriber {
  transcribe(audio: Blob, mime: string, timeoutMs: number): Promise<Transcript>
}

type Segment = { start: number; end: number; avg_logprob: number; no_speech_prob: number }

function weighted(segments: Segment[], pick: (s: Segment) => number): number | null {
  const total = segments.reduce((n, s) => n + Math.max(0, s.end - s.start), 0)
  if (!total) return null
  return segments.reduce((n, s) => n + pick(s) * Math.max(0, s.end - s.start), 0) / total
}

/** Whisper via the OpenAI API. SDK retries are off: server/ai/retry.ts owns the budget. */
export function openaiTranscriber(client?: Pick<OpenAI, 'audio'>): Transcriber {
  return {
    async transcribe(audio, mime, timeoutMs) {
      let res
      try {
        // Created per call so that a missing key surfaces as a classified error, not at import time.
        const api = client ?? new OpenAI({ maxRetries: 0 })
        // English only: auto-detection can pick the speaker's first language on a hesitant start.
        // Whisper detects the container from the file name, so the extension must match (m4a, webm …).
        const file = await toFile(audio, `take.${extForMime(mime) ?? 'webm'}`, { type: mime })
        res = await api.audio.transcriptions.create({
          model: 'whisper-1', file, language: 'en', response_format: 'verbose_json', timestamp_granularities: ['word', 'segment'],
        }, { timeout: timeoutMs })
      } catch (e) {
        // A 400 means the audio itself could not be read (corrupt, empty, unsupported).
        if (e instanceof APIError && e.status === 400) throw new AiError('invalid_input', { cause: e })
        throw classify(e)
      }
      const segments = (res.segments ?? []) as Segment[]
      return {
        text: res.text.trim(),
        words: (res.words ?? []).map((w) => ({ word: w.word, start: w.start, end: w.end })),
        durationS: res.duration,
        avgLogprob: weighted(segments, (s) => s.avg_logprob),
        noSpeechProb: weighted(segments, (s) => s.no_speech_prob),
        transcriberId: 'openai/whisper-1',
      }
    },
  }
}

// An invented 60-word answer (local dev, e2e).
const DEFAULT_TEXT = 'In my second year I built a course planner with two classmates. I owned the scheduling engine. '
  + 'First I listed the rules students cared about, then I wrote a solver that checked time conflicts and prerequisites. '
  + 'We tested it with twelve students. Planning time went from about an hour to fifteen minutes, '
  + 'and I learned to ask real users early.'

export function fakeTranscript(text = DEFAULT_TEXT): Transcript {
  const words = text.split(/\s+/).filter(Boolean).map((word, i) => ({ word, start: i * 0.4, end: i * 0.4 + 0.3 }))
  return { text, words, durationS: words.length * 0.4, avgLogprob: -0.2, noSpeechProb: 0.01, transcriberId: 'fake' }
}

/** Fake transcriber: scripted results (queue), else the default above. */
export function fakeTranscriber(script: (Transcript | Error | { delayMs: number })[] = []): Transcriber & { calls: number } {
  const t = {
    calls: 0,
    async transcribe(): Promise<Transcript> {
      t.calls++
      let next = script.shift()
      while (next && 'delayMs' in next) {
        await new Promise((r) => setTimeout(r, (next as { delayMs: number }).delayMs))
        next = script.shift()
      }
      if (next instanceof Error) throw next
      return next ?? fakeTranscript()
    },
  }
  return t
}

/** Transcriber chosen by TRANSCRIBER (openai | fake). */
export function getTranscriber(): Transcriber {
  return process.env.TRANSCRIBER === 'fake' ? fakeTranscriber() : openaiTranscriber()
}
