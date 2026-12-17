<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useGreGroup } from '@/stores/greGroup'
import { useDay } from '@/stores/day'
import WordCard from '@/components/gre/WordCard.vue'
import RatingBar from '@/components/gre/RatingBar.vue'
import AppIcon from '@/components/AppIcon.vue'
import type { Grade } from '@shared/greSchedule'

const g = useGreGroup()
const day = useDay()
const router = useRouter()
// Every answer is saved as it happens, so leaving loses nothing; words not answered yet stay untouched.
const exit = () => void router.push('/')

const s = computed(() => g.summary)
const doneToday = computed(() => !!s.value && (s.value.goalCards ?? 0) > 0 && s.value.cardsDone >= (s.value.goalCards ?? 0))
const nothingScheduled = computed(() => !!s.value && !s.value.cards.length && (s.value.goalCards ?? 0) === 0 && s.value.cardsDone === 0)
// The answered card slides away by how it went: forgot left, hard down, easy right.
const leaving = ref<Grade>(2)
function rate(grade: Grade) {
  leaving.value = grade
  void g.rate(grade)
}
function learn() {
  leaving.value = 2
  void g.learn()
}

// A new practice day (04:00 rollover) means a new queue.
watch(() => day.state?.day, (d, prev) => { if (prev && d !== prev) void g.start() })

onMounted(() => {
  day.listen()
  void g.start()
})
</script>

<template>
  <section class="gre">
    <div v-if="g.phase === 'loading'" class="muted">Loading…</div>

    <div v-else-if="g.phase === 'error'" class="card stack" role="alert">
      <p class="error">Couldn't load — check your connection.</p>
      <button @click="g.start()">Retry</button>
    </div>

    <template v-else-if="(g.phase === 'card' || g.phase === 'wrapUp') && g.current">
      <header class="top">
        <span class="count">{{ g.phase === 'wrapUp' ? '组末回顾' : '本组' }} {{ g.progress.done + 1 }} / {{ g.progress.total }}</span>
        <span class="top-actions">
          <button v-if="g.phase === 'wrapUp'" class="link end" :disabled="g.saving" @click="g.endWrapUp()">结束</button>
          <button class="link exit" @click="exit">退出</button>
        </span>
      </header>
      <div class="pips" aria-hidden="true"><i v-for="n in g.progress.total" :key="n" :class="{ on: n <= g.progress.done, now: n === g.progress.done + 1 }" /></div>
      <p v-if="g.lastWhy" class="why" role="status">{{ g.lastWhy }}</p>

      <div class="card-stack" :class="{ flat: g.side === 'back' }">
        <Transition enter-active-class="card-in" :leave-active-class="`card-out-${leaving}`" mode="out-in">
          <WordCard :key="`${g.phase}-${g.progress.done}`" :word="g.current!.word" :side="g.side" />
        </Transition>
      </div>

      <footer class="actions">
        <p v-if="g.failed" class="error" role="alert">Couldn't save — tap again to retry.</p>
        <button v-if="g.side === 'front'" class="primary big reveal" @click="g.reveal()">显示答案</button>
        <button v-else-if="g.phase === 'card' && g.current!.type === 'new'" class="primary big learned" :disabled="g.saving" @click="learn">记住了，下一个</button>
        <RatingBar v-else :disabled="g.saving" @rate="rate" />
      </footer>
    </template>

    <div v-else-if="g.phase === 'summary'" class="summary stack">
      <p v-if="g.lastWhy" class="why" role="status">{{ g.lastWhy }}</p>
      <template v-if="nothingScheduled">
        <h2>今天没有安排</h2>
        <p class="muted">No reviews are due and the word list is used up. Import more words to continue.</p>
      </template>
      <template v-else>
        <div class="sum-card stamp"><AppIcon name="check" :size="38" /></div>
        <h2>{{ doneToday ? '今天的 GRE 完成了' : '这组完成了' }}</h2>
        <p class="stat" data-summary>今天 {{ s!.cardsDone }} / {{ s!.goalCards ?? 0 }} 张 · 还有 {{ s!.dueRemaining }} 个到期复习</p>
        <button v-if="s!.cards.length" class="primary big again" @click="g.start()">再来一组</button>
      </template>
      <button class="big exit" @click="exit">回到今天</button>
    </div>
  </section>
</template>

<style scoped>
.gre { display: flex; flex-direction: column; gap: 12px; min-height: calc(100dvh - 140px); }
.top { display: flex; justify-content: space-between; align-items: center; font-weight: 700; }
.top-actions { display: flex; gap: 14px; }
.top-actions .link { color: var(--muted); font-weight: 700; }
.pips { display: flex; gap: 6px; }
.pips i { flex: 1; height: 10px; border-radius: 4px; background: var(--border); transition: background 0.2s; }
.pips i.on { background: var(--sun); }
.pips i.now { background: var(--sun-soft); box-shadow: inset 0 0 0 1.5px var(--sun); }
.why { background: var(--sun-soft); border-radius: 12px; padding: 8px 12px; margin: 0; font-size: 0.9rem; }
.card-in { animation: card-in 0.3s var(--out); }
@keyframes card-in { from { transform: scale(0.94) rotate(2deg); opacity: 0.4; } }
.card-out-0 { animation: out-forgot 0.24s ease-in forwards !important; }
.card-out-1 { animation: out-hard 0.24s ease-in forwards !important; }
.card-out-2 { animation: out-easy 0.24s ease-in forwards !important; }
@keyframes out-forgot { to { transform: translate(-70px, 20px) rotate(-10deg); opacity: 0; } }
@keyframes out-hard { to { transform: translateY(40px) scale(0.96); opacity: 0; } }
@keyframes out-easy { to { transform: translate(70px, -20px) rotate(10deg); opacity: 0; } }
.actions { position: sticky; bottom: calc(76px + env(safe-area-inset-bottom)); margin-top: auto; padding-top: 12px; background: var(--bg); }
.big { width: 100%; min-height: 52px; font-size: 1.05rem; font-weight: 800; border-radius: 99px; }
.gre .primary { background: var(--sun); border-color: var(--sun); color: var(--on-color); }
.sum-card { width: 96px; height: 76px; margin-top: 56px; border-radius: 16px; display: grid; place-items: center; background: var(--sun); color: var(--on-color); transform: rotate(-5deg); }
.summary h2 { margin: 12px 0 0; font-size: 1.5rem; line-height: 1.25; }
.stat { margin: 0; font-size: 1.05rem; }
@media (min-width: 768px) { .actions { bottom: 16px; } }
</style>
