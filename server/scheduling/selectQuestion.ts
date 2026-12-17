import { RULES } from '../../shared/rules.js'
import { AUDIENCES, CATEGORIES, type Audience, type Category } from '../../shared/interview.js'

// New-question selection (spec §6.2). Pure: the API feeds it interview_context().
// planToday adds the repeat branch of §6.1. Weakness focus (§6.2.3) arrives in Plan 2c.

export type Recent = { category: Category; audience: Audience | null; isRepeat?: boolean }
export type DedupeKey = { questionId: number; category: Category; competency: string; topic: string; audience: Audience | null }
export type Context = {
  recent: Recent[] // submitted practices, newest first
  recentTexts: string[]
  dedupeKeys: DedupeKey[]
  profile: { resume: string; background: string; targetRoles: string } | null
  due?: { questionId: number; dueOn: string }[] // due and not snoozed today, oldest first
}
export type NewPlan = { category: Category; audience: Audience | null }

const pick = <T>(tied: T[], rand: () => number): T => tied[Math.min(tied.length - 1, Math.floor(rand() * tied.length))]

/** Category whose target weight most exceeds its share of the last COVERAGE_WINDOW practices. */
export function pickCategory(recent: Recent[], weights: Record<Category, number>, rand: () => number): Category {
  const window = recent.slice(0, RULES.COVERAGE_WINDOW)
  const gap = (c: Category) => weights[c] - (window.length ? window.filter((r) => r.category === c).length / window.length : 0)
  const best = Math.max(...CATEGORIES.map(gap))
  return pick(CATEGORIES.filter((c) => Math.abs(gap(c) - best) < 1e-9), rand)
}

/** Least-used audience among the last AUDIENCE_WINDOW project questions. */
export function pickAudience(recent: Recent[], rand: () => number): Audience {
  const window = recent.filter((r) => r.category === 'project').slice(0, RULES.AUDIENCE_WINDOW)
  const uses = (a: Audience) => window.filter((r) => r.audience === a).length
  const least = Math.min(...AUDIENCES.map(uses))
  return pick(AUDIENCES.filter((a) => uses(a) === least), rand)
}

export function planNew(ctx: Context, rand: () => number = Math.random): NewPlan {
  const category = pickCategory(ctx.recent, RULES.CATEGORY_WEIGHTS, rand)
  return { category, audience: category === 'project' ? pickAudience(ctx.recent, rand) : null }
}

const norm = (s: string) => s.trim().toLowerCase()

/** Id of an earlier question with the same category, competency, topic and audience (spec §6.2.5). */
export function isDuplicate(
  q: { category: Category; competency: string; topic: string; audience: Audience | null },
  keys: DedupeKey[],
): number | null {
  const hit = keys.find((k) => k.category === q.category && k.competency === q.competency
    && (k.audience ?? null) === (q.audience ?? null) && norm(k.topic) === norm(q.topic))
  return hit ? hit.questionId : null
}

export type TodayPlan = { kind: 'repeat'; questionId: number } | ({ kind: 'new' } & NewPlan)

/** New question or the oldest due repeat (spec §6.1). */
export function planToday(ctx: Context, rand: () => number = Math.random): TodayPlan {
  const newInLast5 = ctx.recent.slice(0, 5).filter((r) => !r.isRepeat).length
  const oldest = ctx.due?.[0]
  if (newInLast5 >= RULES.NEW_MIN_IN_LAST_5 && oldest) return { kind: 'repeat', questionId: oldest.questionId }
  return { kind: 'new', ...planNew(ctx, rand) }
}
