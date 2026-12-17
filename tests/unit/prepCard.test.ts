import { mount } from '@vue/test-utils'
import PrepCard from '@/components/interview/PrepCard.vue'

const card = { focus: 'What it tests', structure: ['Answer first'], keywords: [] as { term: string; meaning: string }[], patterns: ['The key change was …'], materials: [] }

test('shows focus, structure and patterns', () => {
  const text = mount(PrepCard, { props: { card } }).text()
  expect(text).toContain('What it tests')
  expect(text).toContain('Answer first')
  expect(text).toContain('The key change was …')
})

test('a card saved earlier with keywords does not show them', () => {
  const text = mount(PrepCard, { props: { card: { ...card, keywords: [{ term: 'trade-off', meaning: 'giving up one benefit' }] } } }).text()
  expect(text).not.toContain('trade-off')
  expect(text).not.toContain('关键词')
})

test('memories show with their source; the one the question used says so; plans say they are not done', () => {
  const w = mount(PrepCard, { props: { card: { ...card, materials: [
    { id: 'a', title: 'Unity rhythm game', kind: 'experience' as const, summary: 'Wrote the beat code.', origin: 'note' as const, needsReview: false, why: 'question' as const },
    { id: 'b', title: 'Course planner', kind: 'idea' as const, summary: 'Plans a v2.', origin: 'answer' as const, needsReview: true, why: 'related' as const },
  ] } } })
  const [a, b] = w.findAll('[data-materials] li')
  expect(a.text()).toContain('Unity rhythm game：Wrote the beat code.')
  expect(a.text()).toContain('这道题参考了这条记录。来源：你的随手记')
  expect(b.text()).toContain('（计划，还没做）')
  expect(b.text()).toContain('来源：你的一次回答（待核对）')
  expect(b.text()).not.toContain('这道题参考了')
})

test('no memory and no recurring weakness: nothing extra, as on older cards', () => {
  const w = mount(PrepCard, { props: { card } })
  expect(w.find('[data-materials]').exists()).toBe(false)
  expect(w.find('[data-basis]').exists()).toBe(false)
})

test('the weakness note comes from the stored counts', () => {
  const w = mount(PrepCard, { props: { card: { ...card, basis: { weakness: { tag: 'unclear_ownership', nameZh: '个人贡献不清楚', count: 3, window: 5 } } } } })
  expect(w.find('[data-basis]').text()).toBe('结合了你最近 5 次回答中有 3 次「个人贡献不清楚」的问题。')
})
