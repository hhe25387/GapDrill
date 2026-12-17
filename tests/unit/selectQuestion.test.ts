import { RULES } from '@shared/rules'
import type { Audience, Category } from '@shared/interview'
import { isDuplicate, pickAudience, pickCategory, planNew, planToday } from '../../server/scheduling/selectQuestion'

const recent = (counts: Partial<Record<Category, number>>) =>
  (Object.entries(counts) as [Category, number][]).flatMap(([category, n]) =>
    Array.from({ length: n }, () => ({ category, audience: null as Audience | null })))

test('empty history → project (largest weight)', () => {
  expect(pickCategory([], RULES.CATEGORY_WEIGHTS, () => 0.5)).toBe('project')
})

test('largest gap between target and actual share wins', () => {
  expect(pickCategory(recent({ project: 10, behavioral: 7, concept: 3 }), RULES.CATEGORY_WEIGHTS, () => 0.5)).toBe('concept')
})

test('ties are broken by rand in project, behavioral, concept order', () => {
  const r = recent({ project: 8, behavioral: 7, concept: 5 })
  expect(pickCategory(r, RULES.CATEGORY_WEIGHTS, () => 0)).toBe('project')
  expect(pickCategory(r, RULES.CATEGORY_WEIGHTS, () => 0.99)).toBe('concept')
})

test('only the last COVERAGE_WINDOW practices count', () => {
  // Newest first: 20 concept, then 30 project that fall outside the window.
  const r = [...recent({ concept: 20 }), ...recent({ project: 30 })]
  expect(pickCategory(r, RULES.CATEGORY_WEIGHTS, () => 0.5)).toBe('project')
})

test('project audience: least used in the last AUDIENCE_WINDOW project questions', () => {
  const a = (audience: Audience, n: number) => Array.from({ length: n }, () => ({ category: 'project' as Category, audience }))
  expect(pickAudience([...a('tech', 4), ...a('design', 3), ...a('general', 2)], () => 0.5)).toBe('general')
  expect(pickAudience([], () => 0)).toBe('tech')
})

test('planNew: non-project questions have no audience', () => {
  const plan = planNew({ recent: recent({ project: 8, concept: 5 }), recentTexts: [], dedupeKeys: [], profile: null }, () => 0.5)
  expect(plan).toEqual({ category: 'behavioral', audience: null })
})

test('duplicate: same category, competency, audience and topic (trimmed, case-insensitive)', () => {
  const keys = [{ questionId: 7, category: 'project' as Category, competency: 'ownership', topic: 'course planner', audience: 'tech' as Audience }]
  expect(isDuplicate({ category: 'project', competency: 'ownership', topic: ' Course Planner ', audience: 'tech' }, keys)).toBe(7)
  expect(isDuplicate({ category: 'project', competency: 'ownership', topic: 'course planner', audience: 'design' }, keys)).toBeNull()
})

describe('planToday (spec §6.1)', () => {
  const ctx = (recent: { isRepeat: boolean }[], due: { questionId: number; dueOn: string }[]) => ({
    recent: recent.map((r) => ({ category: 'project' as Category, audience: 'tech' as Audience, isRepeat: r.isRepeat })),
    recentTexts: [], dedupeKeys: [], profile: null, due,
  })
  const news = (n: number) => Array.from({ length: n }, () => ({ isRepeat: false }))
  const reps = (n: number) => Array.from({ length: n }, () => ({ isRepeat: true }))

  test('empty history → new', () => {
    expect(planToday(ctx([], []), () => 0.5).kind).toBe('new')
  })
  test('last 5 = 1 new + 4 repeats with one due → new', () => {
    expect(planToday(ctx([...news(1), ...reps(4)], [{ questionId: 3, dueOn: '2026-10-20' }]), () => 0.5).kind).toBe('new')
  })
  test('last 5 = 2 new + 3 repeats → the oldest due', () => {
    const due = [{ questionId: 4, dueOn: '2026-10-20' }, { questionId: 5, dueOn: '2026-10-25' }]
    expect(planToday(ctx([...reps(3), ...news(2)], due), () => 0.5)).toEqual({ kind: 'repeat', questionId: 4 })
  })
  test('only the last 5 count', () => {
    expect(planToday(ctx([...reps(4), ...news(1), ...news(5)], [{ questionId: 3, dueOn: '2026-10-20' }]), () => 0.5).kind).toBe('new')
  })
  test('nothing due → new', () => {
    expect(planToday(ctx(news(5), []), () => 0.5)).toEqual({ kind: 'new', category: 'behavioral', audience: null })
  })
  test('fewer than 5 recent (3 new) and one due → repeat', () => {
    expect(planToday(ctx(news(3), [{ questionId: 9, dueOn: '2026-10-30' }]), () => 0.5)).toEqual({ kind: 'repeat', questionId: 9 })
  })
})
