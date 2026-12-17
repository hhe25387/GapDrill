import { vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const get = vi.fn()
const update = vi.fn()
vi.mock('@/services/profile', () => ({ profileService: { get, update } }))
const replace = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ replace }) }))
const signOut = vi.fn()
vi.mock('@/stores/session', () => ({ useSession: () => ({ signOut, user: { id: 'u1' } }) }))
const local = { takes: [] as { clientTakeId: string; status: string }[], remove: vi.fn(), exportFile: vi.fn() }
vi.mock('@/local/takes', () => ({ localTakes: {
  list: async () => local.takes, remove: (id: string) => { local.remove(id); local.takes = local.takes.filter((t) => t.clientTakeId !== id) },
  exportFile: async (id: string) => { local.exportFile(id); return new File(['a'], `${id}.webm`) },
} }))
const syncAll = vi.fn(async () => {})
vi.mock('@/local/sync', () => ({ syncAll: (...a: unknown[]) => syncAll(...(a as [])) }))

const { default: SettingsView } = await import('@/views/SettingsView.vue')
const profile = { user_id: 'u1', gre_new_per_day: 5, timezone: 'America/Los_Angeles', ui_lang: 'en', feedback_lang: 'zh', resume_text: 'my resume', background: 'bg', target_roles: '' }

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  localStorage.setItem('hehe.tzAdopted.u1', '1')
})

test('when the profile fails to load, the form is replaced by a retry and nothing can be saved', async () => {
  get.mockRejectedValue(new Error('network'))
  const w = mount(SettingsView)
  await flushPromises()
  expect(w.find('[role="alert"]').text()).toContain("Couldn't load")
  expect(w.find('form').exists()).toBe(false)
  expect(update).not.toHaveBeenCalled()
})

test('save sends the loaded values back unchanged except edits', async () => {
  get.mockResolvedValue(profile)
  update.mockImplementation(async (p) => ({ ...profile, ...p }))
  const w = mount(SettingsView)
  await flushPromises()
  await w.findAll('input').at(-1)!.setValue('SWE intern') // target roles
  await w.find('form').trigger('submit')
  await flushPromises()
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ resume_text: 'my resume', target_roles: 'SWE intern', timezone: 'America/Los_Angeles' }))
})

test('sign out redirects to the login page', async () => {
  get.mockResolvedValue(profile)
  const w = mount(SettingsView)
  await flushPromises()
  await w.find('button.link').trigger('click')
  await flushPromises()
  expect(signOut).toHaveBeenCalled()
  expect(replace).toHaveBeenCalledWith('/login')
})

test('a stored zone missing from the browser list is still selectable', async () => {
  get.mockResolvedValue({ ...profile, timezone: 'UTC' })
  const w = mount(SettingsView)
  await flushPromises()
  expect((w.find('select').element as HTMLSelectElement).value).toBe('UTC')
})

test('new words per day saves within 0–30 and refuses 31', async () => {
  get.mockResolvedValue(profile)
  update.mockImplementation(async (p) => ({ ...profile, ...p }))
  const w = mount(SettingsView)
  await flushPromises()
  await w.find('[data-new-per-day]').setValue(31)
  await w.find('form').trigger('submit')
  await flushPromises()
  expect(update).not.toHaveBeenCalled()
  await w.find('[data-new-per-day]').setValue(12)
  await w.find('form').trigger('submit')
  await flushPromises()
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ gre_new_per_day: 12 }))
})

describe('sign-out with recordings not uploaded yet', () => {
  beforeEach(() => { get.mockResolvedValue(profile); local.takes = [{ clientTakeId: 't1', status: 'pending_upload' }] })

  test('asks first and signs out only after a choice', async () => {
    const w = mount(SettingsView)
    await flushPromises()
    await w.find('button.sign-out').trigger('click')
    await flushPromises()
    expect(w.find('[data-unsynced]').text()).toContain('还有 1 段录音没上传')
    expect(signOut).not.toHaveBeenCalled()
    await w.find('[data-unsynced] button.cancel').trigger('click')
    expect(w.find('[data-unsynced]').exists()).toBe(false)
    expect(signOut).not.toHaveBeenCalled()
  })

  test('delete then sign out', async () => {
    const w = mount(SettingsView)
    await flushPromises()
    await w.find('button.sign-out').trigger('click')
    await flushPromises()
    await w.find('[data-unsynced] button.discard').trigger('click')
    await flushPromises()
    expect(local.remove).toHaveBeenCalledWith('t1')
    expect(signOut).toHaveBeenCalled()
  })

  test('sync first: signs out once nothing is left', async () => {
    syncAll.mockImplementation(async () => { local.takes = [] })
    const w = mount(SettingsView)
    await flushPromises()
    await w.find('button.sign-out').trigger('click')
    await flushPromises()
    await w.find('[data-unsynced] button.sync').trigger('click')
    await flushPromises()
    expect(syncAll).toHaveBeenCalledWith('u1')
    expect(signOut).toHaveBeenCalled()
  })

  test('no pending recordings → signs out at once', async () => {
    local.takes = []
    const w = mount(SettingsView)
    await flushPromises()
    await w.find('button.sign-out').trigger('click')
    await flushPromises()
    expect(signOut).toHaveBeenCalled()
  })
})

test('profile fields explain where they are kept', async () => {
  get.mockResolvedValue(profile)
  const w = mount(SettingsView)
  await flushPromises()
  expect(w.text()).toContain('只存在你的账号里，用来出题')
})

test('the memory switch is saved with the profile', async () => {
  get.mockResolvedValue({ ...profile, use_memory: true })
  update.mockImplementation(async (p) => ({ ...profile, ...p }))
  const w = mount(SettingsView)
  await flushPromises()
  await w.find('[data-use-memory]').setValue(false)
  await w.find('form').trigger('submit')
  await flushPromises()
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ use_memory: false }))
})
