import { COMPETENCIES, WEAKNESS_TAGS, applicableTags, extForMime } from '@shared/interview'

test('vocabulary matches spec §6.10', () => {
  expect(COMPETENCIES).toHaveLength(12)
  expect(WEAKNESS_TAGS).toHaveLength(11)
})

test('tags applicable to each category', () => {
  expect(applicableTags('concept')).toEqual([
    'no_conclusion_first', 'off_topic', 'weak_structure', 'no_closing', 'limited_vocabulary',
    'jargon_mismatch', 'shallow_explanation', 'missing_tradeoff',
  ])
  expect(applicableTags('behavioral')).toContain('unclear_ownership')
  expect(applicableTags('behavioral')).not.toContain('missing_tradeoff')
})

test('recording mime → file extension', () => {
  expect(extForMime('audio/webm;codecs=opus')).toBe('webm')
  expect(extForMime('audio/mp4')).toBe('m4a')
  expect(extForMime('video/mp4')).toBeNull()
})
