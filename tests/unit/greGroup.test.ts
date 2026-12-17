import { vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

const svc = { nextGroup: vi.fn(), learn: vi.fn(), rate: vi.fn() }
vi.mock('@/services/gre', () => ({ greService: svc }))
const dayLoad = vi.fn()
vi.mock('@/stores/day', () => ({ useDay: () => ({ load: dayLoad }) }))
const { useGreGroup } = await import('@/stores/greGroup')

const w = (id: number) => ({ id, word: `w${id}`, pos: 'n', phonetic: null, def_en: `d${id}`, def_zh: `中${id}`, example: null, roots: null })
const group = (cards: { type: 'review' | 'new'; id: number }[], extra = {}) => ({
  day: '2026-11-02', cards: cards.map((c) => ({ type: c.type, step: c.type === 'new' ? 0 : 2, word: w(c.id) })),
  dueRemaining: 0, newRemaining: 0, cardsDone: 0, goalCards: 5, ...extra,
})
const ok = (why = 'ok') => ({ first: true, step: 1, due_on: '2026-11-05', why })

beforeEach(() => {
  setActivePinia(createPinia())
  Object.values(svc).forEach((f) => f.mockReset())
  dayLoad.mockReset()
  svc.rate.mockImplementation(async (_w: number, _k: string, grade: number) => ({ ...ok(), grade }))
  svc.learn.mockResolvedValue({ first: true, step: 0, due_on: '2026-11-03', why: null })
})

test('happy path: reviews (front → back → rate), new words (learn), wrap-up, summary', async () => {
  svc.nextGroup
    .mockResolvedValueOnce(group([{ type: 'review', id: 1 }, { type: 'review', id: 2 }, { type: 'new', id: 3 }]))
    .mockResolvedValueOnce(group([], { cardsDone: 3, goalCards: 3 }))
  const g = useGreGroup()
  await g.start()
  expect(g.phase).toBe('card')
  expect(g.side).toBe('front')
  g.reveal()
  await g.rate(0) // forgot → relearn in wrap-up
  expect(g.lastWhy).toBe('ok')
  g.reveal()
  await g.rate(2)
  expect(g.side).toBe('back') // new word shows the full card immediately
  await g.learn()
  expect(g.phase).toBe('wrapUp')
  expect(g.wrap.map((x) => [x.card.word.id, x.kind])).toEqual([[1, 'relearn'], [3, 'learn_check']])
  g.reveal(); await g.rate(1)
  g.reveal(); await g.rate(2)
  expect(g.phase).toBe('summary')
  expect(svc.rate.mock.calls.map((c) => [c[0], c[1], c[2]])).toEqual([[1, 'review', 0], [2, 'review', 2], [1, 'relearn', 1], [3, 'learn_check', 2]])
  expect(dayLoad).toHaveBeenCalled()
})

test('a failed save keeps the card and the retry reuses the same attempt id', async () => {
  svc.nextGroup.mockResolvedValue(group([{ type: 'review', id: 1 }]))
  svc.rate.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(ok())
  const g = useGreGroup()
  await g.start()
  g.reveal()
  await g.rate(2)
  expect(g.failed).toBe(true)
  expect(g.current?.word.id).toBe(1)
  await g.rate(2)
  expect(svc.rate.mock.calls[0][3]).toBe(svc.rate.mock.calls[1][3])
  expect(g.phase).toBe('summary')
})

test('a stale card (22023) rebuilds the group instead of retrying', async () => {
  svc.nextGroup
    .mockResolvedValueOnce(group([{ type: 'review', id: 1 }]))
    .mockResolvedValueOnce(group([{ type: 'new', id: 9 }]))
  svc.rate.mockRejectedValueOnce({ code: '22023' })
  const g = useGreGroup()
  await g.start()
  g.reveal()
  await g.rate(2)
  expect(svc.rate).toHaveBeenCalledTimes(1)
  expect(g.current?.word.id).toBe(9)
  expect(g.failed).toBe(false)
})

test('ending the wrap-up goes to the summary without submitting', async () => {
  svc.nextGroup.mockResolvedValueOnce(group([{ type: 'new', id: 3 }])).mockResolvedValueOnce(group([]))
  const g = useGreGroup()
  await g.start()
  await g.learn()
  expect(g.phase).toBe('wrapUp')
  g.endWrapUp()
  await vi.waitFor(() => expect(g.phase).toBe('summary'))
  expect(svc.rate).not.toHaveBeenCalled()
})

test('reveal and rate timings are measured and sent', async () => {
  vi.useFakeTimers()
  svc.nextGroup.mockResolvedValue(group([{ type: 'review', id: 1 }]))
  const g = useGreGroup()
  await g.start()
  vi.advanceTimersByTime(3000)
  g.reveal()
  vi.advanceTimersByTime(1200)
  await g.rate(1)
  expect(svc.rate.mock.calls[0].slice(5)).toEqual([3000, 1200])
  vi.useRealTimers()
})

test('an empty group goes straight to the summary', async () => {
  svc.nextGroup.mockResolvedValue(group([], { goalCards: 0 }))
  const g = useGreGroup()
  await g.start()
  expect(g.phase).toBe('summary')
})

test('a repeat rating from another device explains itself', async () => {
  svc.nextGroup.mockResolvedValue(group([{ type: 'review', id: 1 }, { type: 'review', id: 2 }]))
  svc.rate.mockResolvedValueOnce({ first: false, step: 3, due_on: '2026-11-20', why: null })
  const g = useGreGroup()
  await g.start()
  g.reveal()
  await g.rate(2)
  expect(g.lastWhy).toBe('这个词今天已经复习过了')
})

test('after the last card there is never a phase without a current card', async () => {
  let release!: (v: unknown) => void
  svc.nextGroup.mockResolvedValueOnce(group([{ type: 'review', id: 1 }])).mockReturnValueOnce(new Promise((r) => (release = r)))
  const g = useGreGroup()
  await g.start()
  g.reveal()
  const done = g.rate(2)
  await vi.waitFor(() => expect(g.phase).toBe('loading'))
  expect(g.current).toBeNull()
  release(group([]))
  await done
  expect(g.phase).toBe('summary')
})

test('an answer that completes after a restart does not advance the new group', async () => {
  let release!: (v: unknown) => void
  svc.nextGroup.mockResolvedValueOnce(group([{ type: 'review', id: 1 }])).mockResolvedValueOnce(group([{ type: 'review', id: 7 }, { type: 'review', id: 8 }]))
  svc.rate.mockReturnValueOnce(new Promise((r) => (release = r)))
  const g = useGreGroup()
  await g.start()
  g.reveal()
  const pending = g.rate(0)
  await g.start() // e.g. the 04:00 rollover reloads the queue mid-save
  release({ first: true, step: 0, due_on: '2026-11-03', why: 'x' })
  await pending
  expect(g.current?.word.id).toBe(7)
  expect(g.index).toBe(0)
})

test('no relearn is queued when another device already answered first', async () => {
  svc.nextGroup.mockResolvedValue(group([{ type: 'review', id: 1 }]))
  svc.rate.mockResolvedValueOnce({ first: false, step: 3, due_on: '2026-11-20', why: null })
  const g = useGreGroup()
  await g.start()
  g.reveal()
  await g.rate(0)
  expect(g.wrap).toEqual([])
})

describe('late responses and retries (audit F4, F5)', () => {
  const groupOf = (...ids: number[]) => ({ day: '2026-11-01', cards: ids.map((id) => ({ type: 'review', step: 2, word: { id, word: `w${id}` } })), cardsDone: 0, goalCards: 5, dueRemaining: ids.length, newRemaining: 0 })
  const server = (grade: number) => ({ first: true, step: 0, due_on: '2026-11-02', why: 'x', grade })

  test('a late answer from the old group leaves the new group untouched', async () => {
    let release!: (v: unknown) => void
    svc.nextGroup.mockResolvedValueOnce(groupOf(1)).mockResolvedValueOnce(groupOf(7, 8))
    svc.rate.mockReturnValueOnce(new Promise((r) => { release = r }))
    const g = useGreGroup()
    await g.start()
    g.reveal()
    const answer = g.rate(0)
    await g.start()
    expect(g.saving).toBe(false)
    release(server(0))
    await answer
    expect(g.current?.word.id).toBe(7)
    expect(g.wrap).toEqual([])
    expect(g.lastWhy).toBeNull()
  })

  test('a late failure from the old group does not mark the new group failed or block its saving flag', async () => {
    let reject!: (e: unknown) => void, resolveNew!: (v: unknown) => void
    svc.nextGroup.mockResolvedValueOnce(groupOf(1)).mockResolvedValueOnce(groupOf(7))
    svc.rate.mockReturnValueOnce(new Promise((_, r) => { reject = r })).mockReturnValueOnce(new Promise((r) => { resolveNew = r }))
    const g = useGreGroup()
    await g.start()
    g.reveal()
    const oldAnswer = g.rate(1)
    await g.start()
    g.reveal()
    const newAnswer = g.rate(1)
    reject(new Error('timeout'))
    await oldAnswer
    expect(g.failed).toBe(false)
    expect(g.saving).toBe(true)
    resolveNew(server(1))
    await newAnswer
  })

  test('a late stale-card error from the old group does not rebuild the new group', async () => {
    let reject!: (e: unknown) => void
    svc.nextGroup.mockResolvedValueOnce(groupOf(1)).mockResolvedValueOnce(groupOf(7))
    svc.rate.mockReturnValueOnce(new Promise((_, r) => { reject = r }))
    const g = useGreGroup()
    await g.start()
    g.reveal()
    const answer = g.rate(1)
    await g.start()
    reject({ code: '22023' })
    await answer
    expect(svc.nextGroup).toHaveBeenCalledTimes(2)
  })

  test('a slow start that fails later does not turn the newer group into an error', async () => {
    let reject!: (e: unknown) => void
    svc.nextGroup.mockReturnValueOnce(new Promise((_, r) => { reject = r })).mockResolvedValueOnce(groupOf(7, 8))
    const g = useGreGroup()
    const old = g.start()
    await g.start()
    reject(new Error('timed out'))
    await old
    expect(g.phase).toBe('card')
    expect(g.current?.word.id).toBe(7)
  })

  test('a slow summary from the old group does not replace the new group', async () => {
    let release!: (v: unknown) => void
    svc.nextGroup.mockResolvedValueOnce(groupOf(1)).mockReturnValueOnce(new Promise((r) => { release = r })).mockResolvedValueOnce(groupOf(7))
    svc.rate.mockResolvedValue(server(1))
    const g = useGreGroup()
    await g.start()
    g.reveal()
    await g.rate(1) // last card → loading the summary
    await g.start()
    release(groupOf())
    await new Promise((r) => setTimeout(r, 0))
    expect(g.phase).toBe('card')
  })

  test('first answer "forgot" saved but its response lost; the retry says "easy": the relearn follows the server', async () => {
    svc.nextGroup.mockResolvedValueOnce(groupOf(1, 2))
    svc.rate.mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(server(0))
    const g = useGreGroup()
    await g.start()
    g.reveal()
    await g.rate(0)
    await g.rate(2)
    expect(svc.rate.mock.calls[0][3]).toBe(svc.rate.mock.calls[1][3])
    expect(g.wrap.map((w) => w.card.word.id)).toEqual([1])
  })

  test('the reverse: first "easy" saved, retry says "forgot": no relearn', async () => {
    svc.nextGroup.mockResolvedValueOnce(groupOf(1, 2))
    svc.rate.mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(server(2))
    const g = useGreGroup()
    await g.start()
    g.reveal()
    await g.rate(2)
    await g.rate(0)
    expect(g.wrap).toEqual([])
  })
})

test('ending the wrap-up is ignored while an answer is still saving (review M7)', async () => {
  let release!: (v: unknown) => void
  svc.nextGroup.mockResolvedValue(group([{ type: 'review', id: 1 }]))
  const g = useGreGroup()
  await g.start()
  g.reveal()
  await g.rate(0)
  expect(g.phase).toBe('wrapUp')
  g.reveal()
  svc.rate.mockReturnValueOnce(new Promise((r) => { release = r }))
  const saving = g.rate(1)
  g.endWrapUp()
  expect(g.phase).toBe('wrapUp')
  release(ok())
  await saving
  await vi.waitFor(() => expect(g.phase).toBe('summary'))
  expect(svc.nextGroup).toHaveBeenCalledTimes(2)
})
