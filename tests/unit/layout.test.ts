import { mount } from '@vue/test-utils'
import { vi } from 'vitest'
import { createPinia } from 'pinia'
const replace = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ replace }) }))
const { default: AppLayout } = await import('@/components/AppLayout.vue')
const { useSession } = await import('@/stores/session')

function setWidth(min768: boolean) {
  window.matchMedia = vi.fn().mockImplementation((q: string) => ({
    matches: q.includes('768') ? min768 : false, media: q, addEventListener() {}, removeEventListener() {},
  }))
}

const pinia = createPinia()
const mountLayout = () => mount(AppLayout, { global: { plugins: [pinia], stubs: ['RouterLink', 'RouterView'] } })

test('narrow screens get a bottom tab bar', () => {
  setWidth(false)
  const w = mountLayout()
  expect(w.find('nav.tabbar').exists()).toBe(true)
  expect(w.find('nav.sidebar').exists()).toBe(false)
})

test('wide screens get a sidebar', () => {
  setWidth(true)
  const w = mountLayout()
  expect(w.find('nav.sidebar').exists()).toBe(true)
  expect(w.find('nav.tabbar').exists()).toBe(false)
})

test('a sign-out from anywhere (e.g. revoked token) returns to /login', async () => {
  setWidth(false)
  mountLayout()
  const s = useSession(pinia)
  s.$patch({ status: 'signedIn' })
  await Promise.resolve()
  s.$patch({ status: 'signedOut' })
  await new Promise((r) => setTimeout(r))
  expect(replace).toHaveBeenCalledWith('/login')
})

test('the tab bar has Today, Interview, GRE and Progress; settings sit behind the profile button', () => {
  setWidth(false)
  const w = mount(AppLayout, { global: { plugins: [pinia], stubs: { RouterView: true, RouterLink: { props: ['to'], template: '<a :data-to="to"><slot /></a>' } } } })
  expect(w.findAll('nav a').map((a) => a.attributes('data-to'))).toEqual(['/', '/interview', '/gre', '/progress'])
})
