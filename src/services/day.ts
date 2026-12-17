import { apiFetch } from './supabase'

export type DayState = {
  day: string
  goals: { interview: number; greNew: number; cards: number }
  done: { interview: boolean; gre: boolean; material: boolean }
  cardsDone: number
  dueAtOpen: number
}

export const dayService = {
  /** Snapshots today's goals on the server (first call of the practice day) and returns the day's state. */
  open: () => apiFetch<DayState>('/api/day/open', { method: 'POST' }),
}
