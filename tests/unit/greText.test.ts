import { splitExample, highlight, zhMeanings, synonyms } from '@shared/greText'

test('splitExample separates English and Chinese', () => {
  expect(splitExample('Do you deny it? — 你否认吗？')).toEqual({ en: 'Do you deny it?', zh: '你否认吗？' })
  expect(splitExample('Only English.')).toEqual({ en: 'Only English.', zh: '' })
  expect(splitExample(null)).toEqual({ en: '', zh: '' })
})

test('highlight marks the word and simple inflections, case-insensitively', () => {
  const hits = (s: string, w: string) => highlight(s, w).filter((p) => p.hit).map((p) => p.text)
  expect(hits('Do you deny it', 'deny')).toEqual(['deny'])
  expect(hits('She denies it; he denied it', 'deny')).toEqual(['denies', 'denied'])
  expect(hits('Abated quickly. It abates.', 'abate')).toEqual(['Abated', 'abates'])
  expect(hits('The prompts were obscure', 'prom')).toEqual([]) // whole words only
  expect(highlight('no match here', 'deny').map((p) => p.text).join('')).toBe('no match here')
})

test('zhMeanings splits on Chinese separators, max 4', () => {
  expect(zhMeanings('否认，拒绝接受；拒绝给予')).toEqual(['否认', '拒绝接受', '拒绝给予'])
  expect(zhMeanings('a；b；c；d；e')).toHaveLength(4)
  expect(zhMeanings(null)).toEqual([])
})

test('synonyms come from the "≈ a, b" roots field', () => {
  expect(synonyms('≈ bombastic, pretentious')).toEqual(['bombastic', 'pretentious'])
  expect(synonyms('a- (to) + batre (beat)')).toEqual([])
  expect(synonyms(null)).toEqual([])
})
