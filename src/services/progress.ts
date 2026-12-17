import { supabase } from './supabase'
import type { DayLog } from '@shared/checkin'

type Row = {
  day: string; interview_done: boolean; gre_done: boolean; gre_activity: boolean; material_activity: boolean
}

export type Accuracy = { correct: number; attempts: number }
/** Counts of [忘了, 有点费劲, 很顺] for first ratings at a given level. */
export type RecallRow = { step: number; onTime: [number, number, number]; overdue: [number, number, number] }
export type GreStats = {
  learned: number
  longTerm: number
  dueRemaining: number
  backlog: { day: string; dueAtOpen: number }[]
  recallByStep: RecallRow[]
  groupMedianSec: number | null
  legacyMc: Accuracy
}

export const progressService = {
  async greStats(): Promise<GreStats> {
    const { data, error } = await supabase.rpc('gre_stats')
    if (error) throw error
    return data as GreStats
  },
  async logs(): Promise<DayLog[]> {
    const { data, error } = await supabase.from('daily_log_view').select('*').order('day')
    if (error) throw error
    return (data as Row[]).map((r) => ({
      day: r.day, interviewDone: r.interview_done, greDone: r.gre_done,
      greActivity: r.gre_activity, materialActivity: r.material_activity,
    }))
  },
}
