import { defineStore } from 'pinia'
import { dayService, type DayState } from '@/services/day'
import { useProfile } from '@/stores/profile'
import { practiceDay } from '@shared/practiceDay'

// Window listeners live for the page, not the store state (which is reset on sign-out).
let listening = false

export const useDay = defineStore('day', {
  state: () => ({ state: null as DayState | null, error: false }),
  actions: {
    async load() {
      try {
        this.state = await dayService.open()
        this.error = false
      } catch {
        this.error = true
      }
    },
    /**
     * A page left open across the 04:00 boundary must move to the new practice day.
     * Only forward: the server never moves the day backwards (e.g. after a westward timezone change).
     */
    async refreshIfDayChanged() {
      const tz = useProfile().timezone
      if (!this.state || practiceDay(new Date(), tz) > this.state.day) await this.load()
    },
    listen() {
      if (listening) return
      listening = true
      const onWake = () => { if (document.visibilityState !== 'hidden') void this.refreshIfDayChanged() }
      document.addEventListener('visibilitychange', onWake)
      window.addEventListener('focus', onWake)
    },
  },
})
