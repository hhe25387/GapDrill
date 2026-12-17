import { defineStore } from 'pinia'
import { profileService, type Profile, type ProfilePatch } from '@/services/profile'
import { locale } from '@/i18n'
import { memoryService } from '@/services/memory'

export const useProfile = defineStore('profile', {
  state: () => ({ profile: null as Profile | null }),
  getters: { timezone: (s) => s.profile?.timezone ?? 'UTC' },
  actions: {
    async load() {
      this.profile = await profileService.get()
      locale.value = this.profile.ui_lang
      await this.adoptDeviceTimezoneOnce()
    },
    /** First run on a device: replace the UTC default with the device zone, once (an explicit UTC choice sticks). */
    async adoptDeviceTimezoneOnce() {
      const marker = `hehe.tzAdopted.${this.profile!.user_id}`
      try {
        if (localStorage.getItem(marker)) return
        localStorage.setItem(marker, '1')
      } catch {
        return
      }
      const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone
      if (this.profile!.timezone !== 'UTC' || !deviceTz || deviceTz === 'UTC') return
      // The server rejects zones Postgres doesn't know; keep UTC rather than failing the load.
      await this.save({ timezone: deviceTz }).catch(() => {})
    },
    async save(patch: ProfilePatch) {
      this.profile = await profileService.update(patch)
      locale.value = this.profile.ui_lang
      if ('resume_text' in patch || 'background' in patch || 'target_roles' in patch) this.rememberProfile()
    },
    /** The profile also feeds memory. A new snapshot replaces what the previous one gave (except items the user edited). */
    rememberProfile() {
      const p = this.profile!
      const body = [p.resume_text && `Resume:\n${p.resume_text}`, p.background && `Background:\n${p.background}`,
        p.target_roles && `Target roles: ${p.target_roles}`].filter(Boolean).join('\n\n')
      // An empty profile retires what the old one gave (memory_add returns null and saves nothing).
      memoryService.add('profile', body.slice(0, 8000)).then((s) => { if (s) memoryService.processInBackground() }).catch(() => {})
    },
  },
})
