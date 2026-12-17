import { findQuote, normalizeForMatch } from '@shared/quote'

const text = 'So, first: I led the team, and we shipped. Then I led the team again.'

test('case, punctuation and spacing differences still match', () => {
  expect(findQuote('I led the team, and we shipped.', 'i led the team and we shipped')).toEqual({ start: 0, end: 30 })
  expect(findQuote(text, '  I LED   the team,  AND we shipped ')).not.toBeNull()
})

test('offsets slice the original text back to the matched span', () => {
  const r = findQuote(text, 'led the team and we')!
  expect(text.slice(r.start, r.end)).toBe('led the team, and we')
})

test('a repeated phrase matches its first occurrence', () => {
  const r = findQuote(text, 'I led the team')!
  expect(r.start).toBe(text.indexOf('I led'))
})

test('fewer than MIN_QUOTE_WORDS words, or not in the text → null', () => {
  expect(findQuote(text, 'the team')).toBeNull()
  expect(findQuote(text, 'we never shipped it')).toBeNull()
  expect(findQuote(text, '')).toBeNull()
})

test('a quote must match whole words', () => {
  expect(findQuote('we shipped the planner', 'e shipped the')).toBeNull()
})

test('apostrophes are ignored, other punctuation separates words', () => {
  expect(findQuote("I don't know the follow-up", 'dont know the follow up')).not.toBeNull()
  expect(normalizeForMatch('A,b').text).toBe('a b')
})

test('characters whose lower case is longer, and decomposed accents, keep offsets right', () => {
  const t = 'We met in İstanbul and then we shipped the planner fast.'
  const r = findQuote(t, 'we shipped the planner')!
  expect(t.slice(r.start, r.end)).toBe('we shipped the planner')
  const end = findQuote(t, 'shipped the planner fast')!
  expect(t.slice(end.start, end.end)).toBe('shipped the planner fast')
  expect(findQuote('I had a cafe\u0301 meeting today', 'a café meeting today')).not.toBeNull()
})
