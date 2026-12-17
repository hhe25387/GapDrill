import { mount } from '@vue/test-utils'
import TakeList from '@/components/interview/TakeList.vue'
import type { Row } from '@/stores/interview'

const local = (over: Partial<Row> = {}) => ({
  kind: 'local', key: 'a', takeNo: null, durationS: 9, status: 'pending_upload', ...over,
}) as Row
const list = (rows: Row[]) => mount(TakeList, { props: { rows, selectable: false, source: async () => 'blob:x' } })

test('a take that failed to upload shows why', () => {
  const w = list([local({ lastError: 'upload · 0 · Load failed · 1 B' })])
  expect(w.find('[data-upload-error]').text()).toContain('upload · 0 · Load failed · 1 B')
})

test('a take with no failure shows no error', () => {
  expect(list([local()]).find('[data-upload-error]').exists()).toBe(false)
})

test('a failed playback shows the browser error name', async () => {
  const w = mount(TakeList, { props: { rows: [local()], selectable: false, source: async () => { throw new DOMException('no', 'NotSupportedError') } } })
  await w.find('button.play').trigger('click')
  await vi.waitFor(() => expect(w.find('.error').text()).toContain('NotSupportedError'))
})
