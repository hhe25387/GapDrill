import { supabase } from './supabase'
import type { Grade } from '@shared/greSchedule'

/** A word as shown on a recall card (gre_word_card in SQL). */
export type CardWord = { id: number; word: string; pos: string; phonetic: string | null; def_en: string; def_zh: string | null; example: string | null; roots: string | null }
export type Card = { type: 'review' | 'new'; step: number; word: CardWord }
export type Group = { day: string; cards: Card[]; dueRemaining: number; newRemaining: number; cardsDone: number; goalCards: number | null }
export type RateKind = 'review' | 'relearn' | 'learn_check'
export type RateResult = { first: boolean; step: number; due_on: string; why: string | null; grade: Grade | null }

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args)
  if (error) throw error
  return data as T
}

export const greService = {
  nextGroup: () => rpc<Group>('gre_next_group'),
  learn: (wordId: number, attemptId: string, groupId: string) =>
    rpc<RateResult>('gre_learn', { p_word_id: wordId, p_client_attempt_id: attemptId, p_group_id: groupId }),
  rate: (wordId: number, kind: RateKind, grade: Grade, attemptId: string, groupId: string, revealMs: number, rateMs: number) =>
    rpc<RateResult>('gre_rate', {
      p_word_id: wordId, p_kind: kind, p_grade: grade, p_client_attempt_id: attemptId,
      p_group_id: groupId, p_reveal_ms: revealMs, p_rate_ms: rateMs,
    }),
}
