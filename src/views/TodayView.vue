<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useDay } from '@/stores/day'
import { useProfile } from '@/stores/profile'
import { useSession } from '@/stores/session'
import { localTakes } from '@/local/takes'
import { interviewService, type LastEvaluation } from '@/services/interview'
import { useEvaluation } from '@/stores/evaluation'
import { progressService } from '@/services/progress'
import { memoryService } from '@/services/memory'
import { computeStats, recentDays, type DayLog, type RecentDay } from '@shared/checkin'
import AppIcon from '@/components/AppIcon.vue'
import { t } from '@/i18n'

const day = useDay()
const profile = useProfile()
const logs = ref<DayLog[]>([])
const session = useSession()
const unsynced = ref(0)
const goalDone = computed(() => !!day.state?.done.interview && !!day.state?.done.gre)
const ev = useEvaluation()
const evaluationId = ref<string | null>(null)
const storedStatus = ref<string | null>(null)
// The live status once the evaluation store runs this answer; the stored one until then.
const evalStatus = computed(() => (ev.view && ev.view.id === evaluationId.value ? ev.view.status : storedStatus.value))
const lastEval = ref<LastEvaluation | null>(null)
// Memory waiting for review; a failed read shows nothing rather than a wrong count.
const toReview = ref(0)
memoryService.reviewCount().then((n) => { toReview.value = n }).catch(() => {})
const interviewLine = computed(() => {
  if (!day.state?.done.interview) return '今天的题目'
  switch (evalStatus.value) {
    case 'valid': return '已提交 · 已评分'
    case 'pending': case 'processing': return '已提交 · 评分中'
    case 'error': case 'invalid': return '已提交 · 评分失败，点开重试'
    case 'insufficient': return '已提交 · 回答太短，未评分'
    case 'abandoned': return '已提交 · 评价已结束'
    default: return '已提交'
  }
})
const interviewState = computed(() => {
  if (!day.state?.done.interview) return 'todo'
  if (evalStatus.value === 'pending' || evalStatus.value === 'processing') return 'scoring'
  return evalStatus.value === 'error' || evalStatus.value === 'invalid' ? 'attention' : 'done'
})
const left = computed(() => (day.state ? Number(!day.state.done.interview) + Number(!day.state.done.gre) : 0))
const recent = computed(() => (day.state ? recentDays(logs.value, day.state.day, 14) : []))
const pickedDay = ref<RecentDay | null>(null)
const dayNote = computed(() => {
  const d = pickedDay.value
  if (!d) return '点一颗，看那天做了什么'
  const [, month, date] = d.day.split('-').map(Number)
  const what = d.level === 'full' ? '面试和 GRE 都完成了' : d.level === 'part' ? '只完成了一部分' : d.today ? '还没开始' : '这天没有记录'
  return `${month}月${date}日，${what}`
})
const stats = computed(() => (day.state ? computeStats(logs.value, day.state.day) : null))
const nothingScheduled = computed(() => !!day.state && day.state.goals.cards === 0 && !day.state.done.gre)
const gre = computed(() => day.state && { done: day.state.cardsDone, goal: day.state.goals.cards, due: day.state.dueAtOpen, complete: day.state.done.gre })

// After a 04:00 rollover the streak and history need re-reading too.
watch(() => day.state?.day, async (d, prev) => {
  if (prev && d !== prev) logs.value = await progressService.logs().catch(() => logs.value)
})

onMounted(async () => {
  if (!profile.profile) await profile.load().catch(() => {})
  await day.load()
  day.listen()
  logs.value = await progressService.logs().catch(() => [])
  if (session.user) unsynced.value = (await localTakes.list(session.user.id).catch(() => [])).length
  const today = await interviewService.today().catch(() => null)
  const sess = today?.session
  lastEval.value = today?.lastEvaluation ?? null
  if (sess?.status === 'submitted' && sess.evaluationId) {
    evaluationId.value = sess.evaluationId
    storedStatus.value = sess.evaluationStatus
  }
  // Resume on app open (spec §12.2): only unfinished steps run, and the server decides what may run by itself.
  const current = evaluationId.value ?? lastEval.value?.id ?? null
  if (current) void ev.resume(current)
})
</script>

<template>
  <section class="today">
    <header class="hello">
      <div>
        <h1>{{ t('today') }} <small v-if="day.state" class="muted">{{ day.state.day }}</small></h1>
        <p v-if="day.state" class="muted" data-goal>{{ left ? `今天还差 ${left} 件事` : '今天都做完了' }}</p>
      </div>
      <RouterLink to="/settings" class="avatar" :aria-label="t('settings')"><AppIcon name="user" /></RouterLink>
    </header>
    <p v-if="day.error" class="error" role="alert">Couldn't load today — <button class="link" @click="day.load()">retry</button></p>

    <div v-if="stats" class="streak" data-stat="streak">
      <div class="streak-top">
        <AppIcon name="flame" :size="30" />
        <strong class="streak-num">{{ stats.streak }}</strong>
        <span class="streak-label">{{ t('days') }}<br>{{ t('streak') }}</span>
      </div>
      <div class="pebbles">
        <button v-for="d in recent" :key="d.day" :data-day="d.day" :class="['pebble', d.level, { today: d.today }]" :aria-label="d.day" :aria-pressed="pickedDay?.day === d.day" @click="pickedDay = d" />
      </div>
      <p class="day-note" data-day-note>{{ dayNote }}</p>
    </div>

    <div class="tasks">
      <div class="iv" data-card="interview">
        <RouterLink to="/interview" class="t-mic" :class="interviewState">
          <span v-if="interviewState === 'scoring'" class="dots" aria-hidden="true"><i /><i /><i /></span>
          <AppIcon v-else-if="interviewState === 'todo'" name="mic" :size="34" />
          <AppIcon v-else class="stamp" name="check" :size="38" />
          <b>{{ t('interview') }}</b>
          <span class="line" :class="{ done: day.state?.done.interview }">{{ interviewLine }}</span>
        </RouterLink>
        <RouterLink v-if="ev.stillPending || unsynced" to="/interview" class="iv-notes">
          <span v-if="ev.stillPending" data-earlier>有 {{ ev.stillPending }} 条回答待处理，点开查看</span>
          <span v-if="unsynced">有录音还没上传</span>
        </RouterLink>
      </div>

      <div class="side-tasks">
        <div class="card-stack" :class="{ flat: gre?.complete }">
          <RouterLink to="/gre" class="t-gre" data-card="gre">
            <b>{{ t('gre') }}</b>
            <span v-if="nothingScheduled" data-nothing>今天没有安排 — import more words.</span>
            <template v-else-if="gre">
              <span class="gre-line" data-gre :class="{ done: gre.complete }">今天 {{ Math.min(gre.done, gre.goal) }} / {{ gre.goal }} 张</span>
              <span data-due>今天到期复习 {{ gre.due }} 个</span>
            </template>
            <AppIcon v-if="gre?.complete" class="tile-check stamp" name="check" />
          </RouterLink>
        </div>
        <RouterLink to="/memory" class="t-note" data-card="materials">
          <b>{{ t('materials') }} <small>{{ t('extra') }}</small></b>
          <span v-if="toReview" data-review-count>{{ toReview }} 条记忆待核对</span>
          <span v-else>记一笔经历或想法</span>
        </RouterLink>
      </div>
    </div>
  </section>
</template>

<style scoped>
.today { display: flex; flex-direction: column; gap: 14px; }
.hello { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
h1 { margin: 0; }
h1 small { font-size: 0.82rem; font-weight: 400; }
.hello p { margin: 0; font-size: 0.9rem; }
.avatar { flex: none; width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; background: var(--lilac); color: var(--on-color); }

.streak { background: var(--mint); color: var(--on-color); border-radius: 28px 28px 28px 10px; padding: 14px 16px 10px; }
.streak-top { display: flex; align-items: center; gap: 8px; }
.streak-num { font: 900 2.9rem/1 var(--font-num); font-variant-numeric: tabular-nums; }
.streak-label { font-weight: 700; font-size: 0.9rem; line-height: 1.2; }
.pebbles { display: grid; grid-template-columns: repeat(14, minmax(0, 1fr)); gap: 4px; margin-top: 10px; }
.pebble { position: relative; aspect-ratio: 1; padding: 0; min-width: 0; border: none; border-radius: 50% 46% 54% 48%; background: rgba(22, 36, 30, 0.12); transition: transform 0.2s var(--spring); }
.pebble::before { content: ''; position: absolute; inset: -12px -2px; }
.pebble:nth-child(even) { border-radius: 46% 54% 44% 56%; }
.pebble.part { background: rgba(22, 36, 30, 0.34); }
.pebble.full { background: var(--on-color); }
.pebble.today:not(.full) { background: transparent; border: 2px dashed var(--on-color); }
.pebble[aria-pressed='true'] { transform: translateY(-3px) scale(1.2); }
.day-note { margin: 8px 0 0; font-size: 0.84rem; font-weight: 600; min-height: 1.3em; }

.tasks { display: grid; grid-template-columns: minmax(0, 52%) minmax(0, 1fr); gap: 14px; align-items: start; max-width: 440px; margin-top: 4px; }
.iv { display: grid; gap: 8px; }
a { color: inherit; text-decoration: none; }
.t-mic { position: relative; display: grid; place-content: center; justify-items: center; text-align: center; gap: 2px; padding: 14px; aspect-ratio: 1; border-radius: 50%; background: var(--forest); color: var(--on-deep); transition: transform 0.22s var(--spring); }
.t-mic:active, .t-gre:active { transform: scale(0.95); }
.t-mic b { font-size: 1.05rem; line-height: 1.25; }
.t-mic .line { font-size: 0.78rem; line-height: 1.3; }
.t-mic.todo::after { content: ''; position: absolute; inset: 0; border-radius: 50%; border: 2px solid var(--forest); animation: ripple 2.4s var(--out) 3; pointer-events: none; }
@keyframes ripple { to { transform: scale(1.14); opacity: 0; } }
.t-mic.scoring, .t-mic.done { background: var(--accent-soft); color: var(--text); box-shadow: inset 0 0 0 2px var(--forest); }
.t-mic.attention { background: var(--coral-soft); color: var(--text); box-shadow: inset 0 0 0 2px var(--coral); }
.dots { display: flex; gap: 5px; height: 30px; align-items: center; }
.dots i { width: 9px; height: 9px; border-radius: 50%; background: var(--forest); animation: bob 1s ease-in-out infinite; }
.dots i:nth-child(2) { animation-delay: 0.14s; }
.dots i:nth-child(3) { animation-delay: 0.28s; }
@keyframes bob { 50% { transform: translateY(-7px); } }
.iv-notes { display: grid; gap: 2px; text-align: center; font-size: 0.8rem; color: var(--muted); }

.side-tasks { display: grid; gap: 14px; min-width: 0; }
.t-gre, .t-note { display: block; padding: 12px 13px; }
.t-gre { min-height: 92px; background: var(--sun); color: var(--on-color); border-radius: 16px; transform: rotate(-2.5deg); transition: transform 0.22s var(--spring); }
.flat .t-gre { transform: rotate(0); }
.t-note { background: var(--lilac); color: var(--on-color); border-radius: 24px 24px 38px 12px; }
.t-gre b, .t-note b { display: block; font-size: 0.98rem; line-height: 1.3; }
.t-gre span, .t-note span { display: block; font-size: 0.78rem; line-height: 1.35; }
.t-note small { font-weight: 400; font-size: 0.74rem; }
.tile-check { position: absolute; right: 9px; top: 9px; }
</style>
