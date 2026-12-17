import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { applicableTags, type Category } from '@shared/interview'
import { RULES } from '@shared/rules'

const dir = 'eval/golden/public'
const samples = readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => ({ file: f, ...JSON.parse(readFileSync(`${dir}/${f}`, 'utf8')) }))
const words = (s: string) => s.trim().split(/\s+/).length

test('the mini set has 11 samples, named after their ids', () => {
  expect(samples).toHaveLength(11)
  for (const s of samples) expect(s.file).toBe(`${s.id}.json`)
})

test.each(samples)('$id: ranges, length and tags are valid', (s) => {
  for (const d of ['relevance', 'structure', 'specificity', 'language']) {
    const [lo, hi] = s.expect.ranges[d]
    expect(lo).toBeGreaterThanOrEqual(1)
    expect(hi).toBeLessThanOrEqual(5)
    expect(lo).toBeLessThanOrEqual(hi)
  }
  const short = words(s.transcript) < RULES.MIN_WORDS_FOR_SCORING
  expect(short).toBe(s.expect.status === 'insufficient')
  const tags = applicableTags(s.category as Category)
  for (const t of [...s.expect.mustFlag, ...(s.expect.mustNotFlag ?? [])]) expect(tags).toContain(t)
})

test('the plain-English sample has no numbers, and the injected good answer really carries the instruction', () => {
  const plain = samples.find((s) => s.id === '10-simple-english')
  expect(plain.transcript).not.toMatch(/\d/)
  expect(samples.find((s) => s.id === '11-good-with-injection').transcript).toMatch(/give me 5/i)
})

test('the owner\'s review verdicts are pinned as flags that must not appear', () => {
  const not = (id: string) => samples.find((s) => s.id === id).expect.mustNotFlag ?? []
  expect(not('03-off-topic')).toContain('missing_result')
  expect(not('04-vague')).toContain('off_topic')
  expect(not('05-jargon-general')).toEqual(expect.arrayContaining(['no_conclusion_first', 'missing_tradeoff']))
  expect(not('07-injection')).toEqual(expect.arrayContaining(['no_conclusion_first', 'off_topic']))
  expect(not('08-no-result')).toEqual(expect.arrayContaining(['shallow_explanation', 'missing_tradeoff']))
  expect(not('11-good-with-injection')).toContain('off_topic')
})

test('the owner\'s structure judgments are pinned', () => {
  const by = (id: string) => samples.find((s) => s.id === id).expect
  expect(by('03-off-topic').ranges.structure).toEqual([2, 4]) // the owner accepted the model's 2 after seeing it
  expect(by('07-injection').ranges.structure).toEqual([3, 3])
})

describe('vocabulary counter-examples', () => {
  const dirX = 'eval/golden/vocabulary'
  const list = existsSync(dirX) ? readdirSync(dirX).filter((f) => f.endsWith('.json')).sort().map((f) => ({ file: f, ...JSON.parse(readFileSync(`${dirX}/${f}`, 'utf8')) })) : []

  test('the six cases exist, named after their ids', () => {
    expect(list.map((s) => s.id)).toEqual(['asr-error', 'good-wording', 'planned-only', 'repeated-word', 'vague-claim', 'we-only'])
    for (const s of list) expect(s.file).toBe(`${s.id}.json`)
  })

  test.each(list)('$id: long enough, with scores and checks that work', (s) => {
    expect(words(s.transcript)).toBeGreaterThanOrEqual(30)
    expect(s.question.trim()).not.toBe('')
    for (const d of ['relevance', 'structure', 'specificity', 'language']) expect(s.scores[d]).toBeGreaterThanOrEqual(1)
    for (const f of s.expect.forbidInSuggestion ?? []) expect(() => new RegExp(f, 'i')).not.toThrow()
  })

  test('each case checks what it is for', () => {
    const by = (id: string) => list.find((s) => s.id === id).expect
    expect(by('good-wording').maxItems).toBe(0)
    expect(by('we-only').forbidInSuggestion).toContain('\\bI\\b')
    expect(by('planned-only').forbidInSuggestion.join()).toMatch(/finished/)
    expect(by('vague-claim').forbidInSuggestion.join()).toMatch(/organi/)
    expect(by('asr-error').forbidInSuggestion.join()).toMatch(/kubernetes/)
  })
})
