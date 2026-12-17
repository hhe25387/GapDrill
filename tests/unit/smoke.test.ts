import { mount } from '@vue/test-utils'
import App from '@/App.vue'

test('App mounts', () => {
  const wrapper = mount(App, { global: { stubs: ['RouterView'] } })
  expect(wrapper.exists()).toBe(true)
})
