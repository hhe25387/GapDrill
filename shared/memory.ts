// Personal memory shared by the API, the page and tests (supabase/migrations/0025_personal_memory.sql).
// Selection here is plain word overlap and recent use: simple, explainable, and cheap. No embeddings.

import type { Category } from './interview.js'
import { WEAKNESS_TAGS } from './interview.js'

export type MemoryKind = 'background' | 'experience' | 'idea' | 'preference'
export type MemoryStatus = 'active' | 'needs_review' | 'disabled'
export type MemoryOrigin = 'note' | 'profile' | 'answer'
export type MemoryItem = {
  id: string
  kind: MemoryKind
  title: string
  summary: string
  keywords: string[]
  /** Later sources on the same experience, each with its own review state (memory_for returns only those a task may use). */
  facts: MemoryFact[]
  status: MemoryStatus
  /** Why it waits: from an answer, AI unsure, a later source conflicts, or a plan may be done. The last two pause it. */
  reviewReason: 'from_answer' | 'uncertain' | 'conflict' | 'plan_done' | null
  origin: MemoryOrigin
  originSourceId?: string | null
  editedAt: string | null
  /** Retired by a newer profile (memory_add). */
  replacedAt?: string | null
  createdAt: string
  updatedAt: string
  /** Times used to write a question in the last 21 days, and when it last shaped one (memory_for only). */
  recentUses?: number
  lastQuestionAt?: string | null
}
export type MemoryFact = { sourceId: string; text: string; status?: 'active' | 'needs_review'; reason?: 'from_answer' | 'uncertain' | null }

/** One rule for what waits for review (the count on Today and the review area): the item, or one of its facts. */
export const waitsForReview = (i: Pick<MemoryItem, 'status' | 'facts'>) =>
  i.status === 'needs_review' || (i.status !== 'disabled' && i.facts.some((f) => f.status === 'needs_review'))

/** Summary plus the later facts a task was given, for a prompt. Unconfirmed facts say so. */
export function promptText(i: Pick<MemoryItem, 'summary' | 'facts'>): string {
  return [i.summary, ...i.facts.map((f) => `Later: ${f.text}${f.status === 'needs_review' ? ' (unconfirmed)' : ''}`)].join(' ')
}
/** Summary plus later facts, for the prep card. */
export function cardText(i: Pick<MemoryItem, 'summary' | 'facts'>): string {
  return i.facts.length ? `${i.summary}（后来补充：${i.facts.map((f) => f.text).join('；')}）` : i.summary
}

export type MemorySource = {
  id: string
  kind: MemoryOrigin
  body: string
  evaluationId: string | null
  status: 'pending' | 'processing' | 'done' | 'error'
  attempts: number
  errorCode: string | null
  itemsAdded: number
  createdAt: string
  processedAt: string | null
}
export type Performance = { window: number; weaknesses: { tag: string; nameZh: string; count: number }[]; muted?: { tag: string; nameZh: string; until: string }[] }
/** memory_for(): what a task may use. enabled false: the user switched memory off (profiles.use_memory). */
export type MemoryContext = { items: MemoryItem[]; performance: Performance; enabled?: boolean; newPracticesBefore?: number }
export const EMPTY_MEMORY: MemoryContext = { items: [], performance: { window: 0, weaknesses: [] } }

export const MEMORY_KIND_ZH: Record<MemoryKind, string> = { background: '背景与目标', experience: '经历', idea: '想法与计划', preference: '偏好' }
export const MEMORY_ORIGIN_ZH: Record<MemoryOrigin, string> = { note: '你的随手记', profile: '你的档案', answer: '你的一次回答' }

/** How many items of each part a task gets. Small on purpose: only what this task needs. */
export const MEMORY_LIMITS = { questionStories: 3, background: 3, prepMaterials: 2, advice: 3, preferences: 5 } as const
/** An item is related to a text only when they share at least this many meaningful words. */
export const MIN_RELEVANCE = 2

const STOP = new Set(('the and for with that this from have has had was were are you your our their they them what when where which who ' +
  'how why about into over than then there these those been being would could should will just also very much more most some any ' +
  'tell time question answer project course class work worked working thing things make made doing done like really did not').split(' '))

/** Meaningful lower-case English words, with a light ending trim so "designs" meets "design". */
export function terms(text: string): Set<string> {
  const out = new Set<string>()
  for (const w of text.toLowerCase().match(/[a-z][a-z0-9+#.-]*[a-z0-9+#]|[a-z]/g) ?? []) {
    if (w.length < 3 || STOP.has(w)) continue
    out.add(w.length > 5 ? w.replace(/(ing|ed|es|s)$/, '') : w)
  }
  return out
}

// Title and keywords only: a summary is full of everyday words ("built", "students") that would make
// unrelated memories look related.
const itemTerms = (i: Pick<MemoryItem, 'title' | 'keywords'>) => terms([i.title, i.keywords.join(' ')].join(' '))

/** Shared meaningful words between an item's title and keywords and a text. */
export function relevance(item: Pick<MemoryItem, 'title' | 'keywords'>, text: string): number {
  const t = terms(text)
  let n = 0
  for (const w of itemTerms(item)) if (t.has(w)) n++
  return n
}

/** Items that share at least MIN_RELEVANCE words with the text, most related first. Unrelated items never come back. */
export function related<T extends MemoryItem>(items: T[], text: string, limit: number): T[] {
  return items.map((i) => ({ i, r: relevance(i, text) }))
    .filter((x) => x.r >= MIN_RELEVANCE)
    .sort((a, b) => b.r - a.r || b.i.updatedAt.localeCompare(a.i.updatedAt))
    .slice(0, limit).map((x) => x.i)
}

const STORY_CATEGORIES: Category[] = ['behavioral', 'project']

/**
 * Candidates for writing a new question. Stories (experiences and plans) only for story questions, least used
 * lately first, so one familiar project does not take every question. Background goes to every question.
 */
export function pickForQuestion(items: MemoryItem[], category: Category, exclude: string[] = []): { stories: MemoryItem[]; background: MemoryItem[] } {
  let pool = items.filter((i) => (i.kind === 'experience' || i.kind === 'idea') && !exclude.includes(i.id))
  // Never the story behind the latest question again while another one is there: ranking alone does not ensure a change.
  const latest = pool.filter((i) => i.lastQuestionAt).sort((a, b) => b.lastQuestionAt!.localeCompare(a.lastQuestionAt!))[0]
  if (latest && pool.length > 1) pool = pool.filter((i) => i.id !== latest.id)
  const stories = STORY_CATEGORIES.includes(category)
    ? pool.sort((a, b) => (a.recentUses ?? 0) - (b.recentUses ?? 0) || b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, MEMORY_LIMITS.questionStories)
    : []
  const background = items.filter((i) => i.kind === 'background' && i.status === 'active').slice(0, MEMORY_LIMITS.background)
  return { stories, background }
}

/** The most frequent recent weakness that this kind of question can practise, if any. */
export function focusWeakness(p: Performance, category: Category): Performance['weaknesses'][number] | null {
  return p.weaknesses.find((w) => WEAKNESS_TAGS.find((t) => t.code === w.tag)?.appliesTo.includes(category)) ?? null
}

/**
 * Every MEMORY_PLAIN_EVERY-th new practice is written without memory or weaknesses, as before memory existed,
 * so what is already known never decides every question.
 */
export const MEMORY_PLAIN_EVERY = 4
export const isPlainTurn = (newPracticesBefore: number | undefined) => ((newPracticesBefore ?? 0) % MEMORY_PLAIN_EVERY) === MEMORY_PLAIN_EVERY - 1

/** Short labels for prompts (m1, m2 …) so the model never sees or invents database ids. */
export function labelled<T extends { id: string }>(items: T[], prefix: string): { label: string; item: T }[] {
  return items.map((item, n) => ({ label: `${prefix}${n + 1}`, item }))
}
