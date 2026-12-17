import { vi } from 'vitest'
import { mount } from '@vue/test-utils'
import WordCard from '@/components/gre/WordCard.vue'
import RatingBar from '@/components/gre/RatingBar.vue'

const word = { id: 1, word: 'deny', pos: 'v', phonetic: '/dɪˈnaɪ/', def_en: 'to refuse to accept', def_zh: '否认，拒绝接受', example: 'Do you deny it? — 你否认吗？', roots: '≈ refute' }

afterEach(() => vi.unstubAllGlobals())

test('front shows the word and phonetic but not the meaning', () => {
  const w = mount(WordCard, { props: { word, side: 'front' } })
  expect(w.find('.word').text()).toBe('deny')
  expect(w.text()).toContain('/dɪˈnaɪ/')
  expect(w.text()).not.toContain('否认')
  expect(w.find('.example').exists()).toBe(false)
})

test('back shows Chinese meanings, English definition, highlighted example and synonyms', () => {
  const w = mount(WordCard, { props: { word, side: 'back' } })
  expect(w.findAll('.zh').map((z) => z.text())).toEqual(['否认', '拒绝接受'])
  expect(w.find('.en').text()).toBe('to refuse to accept')
  expect(w.find('.ex-en strong').text()).toBe('deny')
  expect(w.find('.ex-zh').text()).toBe('你否认吗？')
  expect(w.findAll('.chip').map((c) => c.text())).toEqual(['refute'])
})

test('speaker buttons speak when supported and are hidden when not', async () => {
  const speak = vi.fn()
  vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn(), getVoices: () => [] })
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) {} })
  const w = mount(WordCard, { props: { word, side: 'back' } })
  await w.find('.speak').trigger('click')
  expect(speak).toHaveBeenCalledWith(expect.objectContaining({ text: 'deny' }))
  vi.unstubAllGlobals()
  // jsdom has no speechSynthesis by default
  const plain = mount(WordCard, { props: { word, side: 'back' } })
  expect(plain.find('.speak').exists()).toBe(false)
})

test('missing phonetic, example and synonyms render nothing for them', () => {
  const w = mount(WordCard, { props: { word: { ...word, phonetic: null, example: null, roots: null }, side: 'back' } })
  expect(w.find('.example').exists()).toBe(false)
  expect(w.find('.syns').exists()).toBe(false)
})

test('rating bar emits the grade and respects disabled', async () => {
  const w = mount(RatingBar)
  await w.find('[data-grade="1"]').trigger('click')
  expect(w.emitted('rate')).toEqual([[1]])
  const d = mount(RatingBar, { props: { disabled: true } })
  expect(d.findAll('button').every((b) => b.attributes('disabled') !== undefined)).toBe(true)
})
