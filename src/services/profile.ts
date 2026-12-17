import { supabase } from './supabase'

export type Profile = {
  user_id: string
  resume_text: string
  background: string
  target_roles: string
  ui_lang: 'en' | 'zh'
  feedback_lang: 'en' | 'zh'
  timezone: string
  gre_new_per_day: number
  /** Questions and advice read personal memory (0027). */
  use_memory: boolean
}
export type ProfilePatch = Partial<Omit<Profile, 'user_id'>>

export const profileService = {
  async get(): Promise<Profile> {
    const { data, error } = await supabase.from('profiles').select('*').single()
    if (error) throw error
    return data as Profile
  },
  async update(patch: ProfilePatch): Promise<Profile> {
    const { data: { user } } = await supabase.auth.getUser()
    const { data, error } = await supabase.from('profiles')
      .update({ ...patch, updated_at: new Date().toISOString() }).eq('user_id', user!.id).select().single()
    if (error) throw error
    return data as Profile
  },
}
