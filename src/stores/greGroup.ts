import { defineStore } from 'pinia'
import type { Grade } from '@shared/greSchedule'
import { greService, type Card, type Group, type RateKind } from '@/services/gre'
import { useDay } from '@/stores/day'

/**
 * One GRE session = one group of up to 5 cards, then an optional wrap-up, then a summary (spec §2.3).
 *   loading → card(front → back → saving) × n → wrapUp(front → back → saving) × m → summary
 * Every answer is saved as it happens, so leaving at any point loses nothing.
 */
export type Phase = 'loading' | 'card' | 'wrapUp' | 'summary' | 'error'
type WrapItem = { card: Card; kind: Extract<RateKind, 'relearn' | 'learn_check'> }

const now = () => Date.now()
const isStale = (e: unknown) => (e as { code?: string })?.code === '22023'

export const useGreGroup = defineStore('greGroup', {
  state: () => ({
    phase: 'loading' as Phase,
    group: null as Group | null,
    groupId: '',
    index: 0,
    side: 'front' as 'front' | 'back',
    wrap: [] as WrapItem[],
    wrapIndex: 0,
    saving: false,
    failed: false,
    lastWhy: null as string | null,
    shownAt: 0,
    revealedAt: 0,
    // One attempt id per answer slot, reused on retry so a lost response can't double-count.
    attemptIds: {} as Record<string, string>,
    summary: null as Group | null,
    // Bumped by start(); anything from before a restart may finish its server write but must not touch this state.
    epoch: 0,
  }),
  getters: {
    current(s): Card | null {
      if (s.phase === 'card') return s.group?.cards[s.index] ?? null
      if (s.phase === 'wrapUp') return s.wrap[s.wrapIndex]?.card ?? null
      return null
    },
    wrapKind(s): WrapItem['kind'] | null {
      return s.phase === 'wrapUp' ? s.wrap[s.wrapIndex]?.kind ?? null : null
    },
    progress(s): { done: number; total: number } {
      return s.phase === 'wrapUp'
        ? { done: s.wrapIndex, total: s.wrap.length }
        : { done: s.index, total: s.group?.cards.length ?? 0 }
    },
  },
  actions: {
    async start() {
      const epoch = ++this.epoch
      this.phase = 'loading'
      this.failed = false
      this.saving = false
      try {
        const g = await greService.nextGroup()
        if (epoch !== this.epoch) return
        if (!g.cards.length) return this.showSummary(g)
        Object.assign(this, { group: g, groupId: crypto.randomUUID(), index: 0, wrap: [], wrapIndex: 0, attemptIds: {}, lastWhy: null })
        this.phase = 'card'
        this.show()
      } catch {
        if (epoch === this.epoch) this.phase = 'error'
      }
    },
    show() {
      // New words go straight to the full card; reviews start with the word only.
      this.side = this.phase === 'card' && this.current?.type === 'new' ? 'back' : 'front'
      this.shownAt = now()
      this.revealedAt = 0
      this.failed = false
    },
    reveal() {
      this.side = 'back'
      this.revealedAt = now()
      this.lastWhy = null
    },
    attemptId(slot: string) {
      return (this.attemptIds[slot] ??= crypto.randomUUID())
    },
    async rate(grade: Grade) {
      const card = this.current
      if (!card || this.saving) return
      const kind: RateKind = this.phase === 'wrapUp' ? this.wrapKind! : 'review'
      const slot = `${this.phase}:${this.phase === 'wrapUp' ? this.wrapIndex : this.index}`
      await this.save(async () => {
        const revealMs = this.revealedAt ? this.revealedAt - this.shownAt : 0
        const r = await greService.rate(card.word.id, kind, grade, this.attemptId(slot), this.groupId, revealMs, now() - (this.revealedAt || this.shownAt))
        return () => {
          if (kind !== 'review') return
          this.lastWhy = r.why ?? (r.first ? null : '这个词今天已经复习过了')
          // Queue a relearn from what the server recorded as today's first: after a lost response the
          // retry replays the first answer, whatever grade was tapped the second time.
          if (r.grade === 0 && r.first) this.wrap.push({ card, kind: 'relearn' })
        }
      })
    },
    async learn() {
      const card = this.current
      if (!card || this.saving || card.type !== 'new') return
      await this.save(async () => {
        await greService.learn(card.word.id, this.attemptId(`card:${this.index}`), this.groupId)
        return () => { this.wrap.push({ card, kind: 'learn_check' }) }
      })
    },
    /** `fn` does the server write and returns the state change to apply if this group is still the current one. */
    async save(fn: () => Promise<() => void>) {
      const epoch = this.epoch
      this.saving = true
      this.failed = false
      try {
        const apply = await fn()
        if (epoch !== this.epoch) return
        apply()
        this.advance()
      } catch (e) {
        if (epoch !== this.epoch) return
        // Stale card (e.g. the day rolled over or another device answered): rebuild from the server.
        if (isStale(e)) await this.start()
        else this.failed = true
      } finally {
        if (epoch === this.epoch) this.saving = false
      }
    },
    advance() {
      if (this.phase === 'card') {
        if (++this.index < this.group!.cards.length) return this.show()
        if (this.wrap.length) {
          this.phase = 'wrapUp'
          this.wrapIndex = 0
          return this.show()
        }
        return this.finish()
      }
      if (++this.wrapIndex < this.wrap.length) return this.show()
      return this.finish()
    },
    /** Wrap-up is optional. */
    endWrapUp() {
      if (this.phase === 'wrapUp' && !this.saving) void this.finish()
    },
    async finish() {
      const epoch = this.epoch
      this.phase = 'loading' // no current card while the summary loads
      try {
        const g = await greService.nextGroup()
        if (epoch === this.epoch) this.showSummary(g)
      } catch {
        if (epoch === this.epoch) this.phase = 'error'
      }
      void useDay().load()
    },
    showSummary(g: Group) {
      this.summary = g
      this.phase = 'summary'
    },
  },
})
