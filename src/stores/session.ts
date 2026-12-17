import { defineStore } from 'pinia'
import type { Session, User } from '@supabase/supabase-js'
import { supabase, AUTH_STORAGE_KEY } from '@/services/supabase'
import { useProfile } from '@/stores/profile'
import { useDay } from '@/stores/day'
import { useInterview, resetInterviewCaches } from '@/stores/interview'
import { useEvaluation } from '@/stores/evaluation'

export type SessionStatus = 'loading' | 'signedIn' | 'signedOut' | 'offline'

/** Network failures keep the user signed in (offline); real auth failures sign out (spec §11.3). */
function isNetworkError(e: unknown): boolean {
  if (e instanceof TypeError) return true
  const err = e as { name?: string; status?: number } | null
  return err?.name === 'AuthRetryableFetchError' || err?.status === 0
}

/** The user from the session supabase-js persisted, even if its token has expired. */
function storedUser(): User | null {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY)
    return raw ? (JSON.parse(raw).user ?? null) : null
  } catch {
    return null
  }
}

/**
 * supabase-js retries a failing token refresh for up to ~30s before getSession resolves.
 * Past this budget we let a known user in as offline; auth events update the status later.
 */
const SESSION_CHECK_TIMEOUT_MS = 5000
const timedOut = Symbol('timeout')

export const useSession = defineStore('session', {
  state: () => ({ status: 'loading' as SessionStatus, user: null as User | null, ready: false }),
  actions: {
    async init() {
      supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT') this.setSignedOut()
        else if (session && session.expires_at! * 1000 > Date.now()) this.setSignedIn(session)
      })
      const stored = storedUser()
      if (stored && !navigator.onLine) {
        this.setOffline(stored)
      } else {
        // getSession refreshes an expired token itself; a network failure comes back as error + null session.
        let timer: ReturnType<typeof setTimeout> | undefined
        const result = await Promise.race([
          supabase.auth.getSession(),
          new Promise<typeof timedOut>((r) => { timer = setTimeout(() => r(timedOut), SESSION_CHECK_TIMEOUT_MS) }),
        ])
        clearTimeout(timer)
        if (result === timedOut) {
          if (stored) this.setOffline(stored)
          else this.setSignedOut()
        } else if (result.data.session) this.setSignedIn(result.data.session)
        else if (stored && result.error && isNetworkError(result.error)) this.setOffline(stored)
        else this.setSignedOut()
      }
      this.ready = true
    },
    setOffline(user: User) {
      this.user = user
      this.status = 'offline'
    },
    setSignedIn(session: Session) {
      // A different account on the same device must not see the previous account's cached data.
      if (this.user && this.user.id !== session.user.id) this.clearUserData()
      this.user = session.user
      this.status = 'signedIn'
    },
    setSignedOut() {
      this.clearUserData()
      this.user = null
      this.status = 'signedOut'
    },
    clearUserData() {
      useProfile().$reset()
      useDay().$reset()
      useInterview().$reset()
      useEvaluation().$reset()
      resetInterviewCaches()
    },
    async signIn(email: string, password: string) {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password })
      if (error) throw error
      this.setSignedIn(data.session)
    },
    /** Returns false when the account needs email confirmation before it can sign in. */
    async signUp(email: string, password: string): Promise<boolean> {
      const { data, error } = await supabase.auth.signUp({ email, password })
      if (error) throw error
      if (data.session) this.setSignedIn(data.session)
      return !!data.session
    },
    async signOut() {
      await supabase.auth.signOut()
      this.setSignedOut()
    },
  },
})
