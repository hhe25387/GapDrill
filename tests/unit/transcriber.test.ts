import { APIError } from 'openai'
import { fakeTranscriber, openaiTranscriber } from '../../server/ai/transcriber'
import { AiError } from '../../server/ai/errors'

const blob = new Blob([new Uint8Array(16)], { type: 'audio/webm' })
const failing = (e: unknown) => ({ audio: { transcriptions: { create: async () => { throw e } } } }) as any

test('fakeTranscriber returns the default invented answer with word timings', async () => {
  const t = await fakeTranscriber().transcribe(blob, 'audio/webm', 1000)
  expect(t.text.split(/\s+/).length).toBeGreaterThanOrEqual(60)
  expect(t.words.length).toBe(t.text.split(/\s+/).length)
  expect(t.transcriberId).toBe('fake')
})

test('an OpenAI 400 → invalid_input; 429 → rate_limited with retry-after; 401 → auth', async () => {
  const err = (status: number, headers: Record<string, string> = {}) => APIError.generate(status, {}, 'x', new Headers(headers))
  await expect(openaiTranscriber(failing(err(400))).transcribe(blob, 'audio/webm', 1000))
    .rejects.toMatchObject({ kind: 'invalid_input' })
  const rl = await openaiTranscriber(failing(err(429, { 'retry-after': '7' }))).transcribe(blob, 'audio/webm', 1000).catch((e) => e)
  expect(rl).toBeInstanceOf(AiError)
  expect(rl).toMatchObject({ kind: 'rate_limited', retryAfterS: 7 })
  await expect(openaiTranscriber(failing(err(401))).transcribe(blob, 'audio/webm', 1000)).rejects.toMatchObject({ kind: 'auth' })
})

test('the file name carries the extension, and segment quality is duration-weighted', async () => {
  let seen: any
  const client = { audio: { transcriptions: { create: async (body: any, opts: any) => {
    seen = { body, opts }
    return { text: ' hello there friend ', duration: 3, words: [{ word: 'hello', start: 0, end: 0.5 }],
      segments: [{ start: 0, end: 1, avg_logprob: -0.2, no_speech_prob: 0.1 }, { start: 1, end: 4, avg_logprob: -0.6, no_speech_prob: 0.3 }] }
  } } } } as any
  const t = await openaiTranscriber(client).transcribe(new Blob([new Uint8Array(4)], { type: 'audio/mp4' }), 'audio/mp4', 9000)
  expect(seen.body).toMatchObject({ model: 'whisper-1', language: 'en', response_format: 'verbose_json', timestamp_granularities: ['word', 'segment'] })
  expect(seen.body.file.name).toBe('take.m4a')
  expect(seen.opts).toEqual({ timeout: 9000 })
  expect(t).toMatchObject({ text: 'hello there friend', durationS: 3, transcriberId: 'openai/whisper-1' })
  expect(t.avgLogprob).toBeCloseTo(-0.5)
  expect(t.noSpeechProb).toBeCloseTo(0.25)
})
