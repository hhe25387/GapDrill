<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, onUnmounted, ref, watch } from 'vue'
import { RULES } from '@shared/rules'
import { useInterview, type Row } from '@/stores/interview'
import { answerState, useEvaluation } from '@/stores/evaluation'
import { useRecorder } from '@/composables/useRecorder'
import PrepCard from '@/components/interview/PrepCard.vue'
import TakeList from '@/components/interview/TakeList.vue'
import EvaluationCard from '@/components/interview/EvaluationCard.vue'
import LastAdvice from '@/components/interview/LastAdvice.vue'
import FoldCard from '@/components/interview/FoldCard.vue'
import { downloadFile } from '@/local/download'

const iv = useInterview()
const ev = useEvaluation()
const recorder = useRecorder({ limitS: RULES.TIME_LIMIT_S })
const selected = ref<string | null>(null)
const userPicked = ref(false)
const earlierSelected = ref<string | null>(null)
let leaving = false
let answeringQuestionId: number | undefined // the question on screen when this recording started
const savingTake = ref(false)
const confirmingAssisted = ref(false)
// From asking for the microphone until the take is stored locally, the practice must not change under it.
const recordingBusy = computed(() => recorder.state.value === 'requesting' || recorder.state.value === 'recording' || savingTake.value)

const onOnline = () => void iv.onOnline()
const RETRY_UPLOADS_MS = 15_000
const retryUploads = () => { if (!document.hidden && !recordingBusy.value) void iv.retryPending() }
let retryTimer: ReturnType<typeof setInterval>
onMounted(() => {
  void iv.load()
  window.addEventListener('online', onOnline)
  document.addEventListener('visibilitychange', retryUploads)
  retryTimer = setInterval(retryUploads, RETRY_UPLOADS_MS)
})
onUnmounted(() => {
  window.removeEventListener('online', onOnline)
  document.removeEventListener('visibilitychange', retryUploads)
  clearInterval(retryTimer)
})
// Leaving mid-recording: stop (frees the mic and the recording lock) and keep what was recorded.
onBeforeUnmount(() => {
  leaving = true
  recorder.cancel()
  if (recorder.state.value === 'recording') void recorder.stop().then((rec) => { if (rec) void iv.saveRecording(rec, answeringQuestionId) })
})

const s = computed(() => iv.session)
const showPrep = computed(() => !!s.value?.prepCard && (s.value.mode === 'assisted' || iv.submitted))
// Last time's advice follows the prep-card rule: before answering in assisted mode, after submitting in mock mode.
const lastAdvice = computed(() => (s.value?.isRepeat && s.value.lastAdvice?.advice?.length ? s.value.lastAdvice : null))
const showLastAdvice = computed(() => !!lastAdvice.value && (s.value!.mode === 'assisted' || iv.submitted))
const confirmedTakeNos = computed(() => (s.value?.takes ?? []).map((t) => t.takeNo))
// Before today's answer: the latest earlier answer's result, with its retry / reselect / regenerate buttons.
const viewingPendingRow = computed(() => ev.pending.some((p) => p.evaluationId === ev.currentId))
const hidden = (questionId: number) => !!s.value?.isRepeat && !iv.submitted && questionId === s.value.question.id
// An unfinished last answer is already a row of the pending list.
const earlierEval = computed(() => {
  const l = iv.today?.lastEvaluation
  return !iv.submitted && l && !ev.pending.some((p) => p.evaluationId === l.id) && !hidden(l.questionId) ? l : null
})
// Folded by default. Selecting an answer (ev.currentId) does not open it: the page selects one by itself on arrival.
const lastAdviceOpen = ref(false)
// By answer, not by section: a re-read can move an answer between the pending list and the last-answer card.
const openAnswer = ref<string | null>(null)
// A swap keeps the session and changes the question. A re-read of the same practice changes neither.
watch(() => s.value && `${s.value.id}:${s.value.question.id}`, (practice) => {
  if (!practice) return
  lastAdviceOpen.value = false
  openAnswer.value = null
})
const isOpen = (id: string) => openAnswer.value === id && ev.currentId === id
const stateOf = (a: Parameters<typeof answerState>[0], id: string) => answerState(a, ev.resuming || ev.inFlight.includes(id))
// The list read on arrival goes stale once a step finishes in this page; the open answer has the live status.
const earlierState = computed(() => {
  const l = earlierEval.value
  return l && stateOf(ev.view?.id === l.id ? ev.view : l, l.id)
})
function openOne(id: string) {
  openAnswer.value = id
  void ev.load(id)
}
function toggleEarlier(id: string) {
  if (isOpen(id)) openAnswer.value = null
  else openOne(id)
}
// One answer is open at a time; closing a row goes back to today's result, or else to the last answer's.
function togglePending(id: string) {
  if (!isOpen(id)) return openOne(id)
  openAnswer.value = null
  const back = s.value?.evaluationId ?? iv.today?.lastEvaluation
  if (typeof back === 'string') return void ev.load(back)
  if (back && back.id !== id && !hidden(back.questionId)) return void ev.load(back.id)
  ev.close()
}
// After submit, the result card is today's answer unless a row is open.
watch(() => [iv.submitted, s.value?.evaluationId, ev.currentId, viewingPendingRow.value] as const, ([submitted, id, current, row]) => {
  if (submitted && id && !row && current !== id) void ev.load(id)
}, { immediate: true })
watch(recordingBusy, (busy) => { if (busy) confirmingAssisted.value = false })

const cloudTakeNo = (rows: Row[], key: string | null) =>
  rows.find((r): r is Extract<Row, { kind: 'cloud' }> => r.kind === 'cloud' && r.key === key)?.takeNo ?? null
const selectedTakeNo = computed(() => cloudTakeNo(iv.rows, selected.value))
const earlierTakeNo = computed(() => cloudTakeNo(iv.earlierRows, earlierSelected.value))
const newestCloud = (rows: Row[]) => [...rows].reverse().find((r) => r.kind === 'cloud')?.key ?? null
const hasLocal = computed(() => iv.local.length > 0)
// A newer take still uploading: the selection would quietly send the older one, and a submit cannot be undone.
const uploadWait = computed(() => iv.rows.some((r) => r.kind === 'local' && r.status !== 'needs_attention') && !userPicked.value)
const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`

// Default choice: the newest confirmed take, until the user picks one themselves.
watch(() => iv.rows, (rows) => {
  if (!userPicked.value || !rows.some((r) => r.key === selected.value)) { selected.value = newestCloud(rows); userPicked.value = false }
}, { immediate: true })
watch(() => iv.earlierRows, (rows) => {
  if (!rows.some((r) => r.key === earlierSelected.value && r.kind === 'cloud')) earlierSelected.value = newestCloud(rows)
}, { immediate: true })
function pick(key: string | null) { selected.value = key; userPicked.value = true }

// A repeat switched to assisted cannot go back (its hints were shown), so it asks first. A new question switches freely.
function chooseMode(mode: 'assisted' | 'mock') {
  if (mode === 'assisted' && s.value?.isRepeat && s.value.mode === 'mock') { confirmingAssisted.value = true; return }
  void iv.setMode(mode)
}
function confirmAssisted() {
  confirmingAssisted.value = false
  void iv.setMode('assisted')
}
const mockLocked = computed(() => !!s.value?.isRepeat && s.value.mode === 'assisted')

async function toggleRecord() {
  if (recorder.state.value === 'recording') return void (await recorder.stop())
  answeringQuestionId = s.value?.question.id
  await recorder.start()
}
// Every finished recording (stop button or the time limit) is saved exactly once, here.
watch(() => recorder.state.value, (st, prev) => {
  if (!leaving && st === 'stopped' && prev === 'recording' && recorder.result.value) {
    savingTake.value = true
    void Promise.resolve(iv.saveRecording(recorder.result.value, answeringQuestionId)).finally(() => { savingTake.value = false })
  }
})

async function exportTake(id: string) {
  downloadFile(await iv.exportLocal(id))
}
const earlierAllUploading = computed(() => iv.earlierRows.every((r) => r.kind === 'cloud' || r.status !== 'needs_attention'))
</script>

<template>
  <section class="stack">
    <h1>🎤 面试练习</h1>

    <p v-if="iv.phase === 'loading'" class="muted">正在准备今天的题目…（第一次可能要半分钟）</p>
    <div v-else-if="iv.phase === 'timeout'" class="card">
      <p>出题超时了。</p><button class="primary" @click="iv.load()">重试</button>
    </div>
    <div v-else-if="iv.phase === 'offlineNoCache'" class="card">
      <p>需要联网获取今天的题目。</p><button class="retry-load" @click="iv.load()">重试</button>
    </div>
    <div v-else-if="iv.phase === 'error'" class="card" role="alert">
      <p>{{ iv.message ?? '加载失败' }}</p><button @click="iv.load()">重试</button>
    </div>

    <template v-else-if="s">
      <p v-if="iv.staleCache" class="card warn">离线显示的是之前的题目（{{ s.day }}）。联网后会换成今天的。</p>

      <div v-if="iv.earlierRows.length" class="card banner-earlier" data-earlier>
        <p v-if="iv.pendingEarlier"><strong>昨天的练习还没提交</strong>。现在提交，会算在今天。</p>
        <p v-else-if="earlierAllUploading"><strong>之前的录音还没上传</strong>。联网时会自动上传。</p>
        <p v-else><strong>之前有录音没能上传</strong>，原因写在每段下面；可以导出保存或删除。</p>
        <TakeList v-model:selected="earlierSelected" :rows="iv.earlierRows" :selectable="!!iv.pendingEarlier" :source="iv.sourceFor"
          @retry="iv.retryLocal" @remove="iv.deleteLocal" @export="exportTake" />
        <button v-if="iv.pendingEarlier" class="submit-earlier" :disabled="!earlierTakeNo || iv.busy"
          @click="iv.submit(earlierTakeNo!, iv.pendingEarlier.id)">提交这一段</button>
      </div>

      <div v-if="iv.otherDevice" class="card warn">
        <p>这次练习在另一台设备上进行。</p>
        <button class="takeover" @click="iv.takeover()">在这台设备继续</button>
      </div>

      <article class="card question">
        <p class="muted small"><strong v-if="s.isRepeat" class="repeat-tag">复练 · 第 {{ s.practiceIndex }} 次 · </strong>{{ s.question.category }}<template v-if="s.question.audience"> · {{ s.question.audience }}</template></p>
        <h2>{{ s.question.text }}</h2>
        <div v-if="!iv.submitted" class="row">
          <div class="modes" role="radiogroup" aria-label="模式">
            <button :class="{ on: s.mode === 'assisted' }" :disabled="recordingBusy" @click="chooseMode('assisted')">辅助（先看准备卡）</button>
            <button :class="{ on: s.mode === 'mock' }" :disabled="recordingBusy || mockLocked" @click="chooseMode('mock')">模拟（提交后才看提示）</button>
          </div>
          <button v-if="iv.canSwap" class="swap link" :disabled="iv.busy || recordingBusy" @click="iv.swap()">换一题（每天 1 次）</button>
        </div>
        <template v-if="s.isRepeat && !iv.submitted">
          <div v-if="confirmingAssisted && s.mode === 'mock'" class="confirm-box">
            <p class="small">切到辅助会看到准备卡和上次的建议，这次不能再切回模拟，也不会推进复练阶段。</p>
            <button class="confirm-assisted" @click="confirmAssisted">确定切到辅助</button>
            <button class="link" @click="confirmingAssisted = false">继续模拟</button>
          </div>
          <p v-if="s.mode === 'assisted'" class="muted small">辅助模式完成不会推进这道题的复练阶段。这次已经看过提示，不能再切回模拟。</p>
          <p v-if="s.assistedRepeatsInARow >= 2" class="small hint">建议这次不看提示试试</p>
          <p v-if="lastAdvice && s.mode === 'mock'" class="muted small">提交后显示上次的建议</p>
        </template>
      </article>

      <PrepCard v-if="showPrep" :card="s.prepCard!" />
      <LastAdvice v-if="showLastAdvice" :day="lastAdvice!.day" :advice="lastAdvice!.advice!" :question-text="s.question.text"
        :open="lastAdviceOpen" @toggle="lastAdviceOpen = !lastAdviceOpen" />

      <section v-if="!iv.submitted" class="card recorder">
        <button class="record primary" :disabled="recorder.state.value === 'requesting' || savingTake || (iv.remaining === 0 && recorder.state.value !== 'recording')" @click="toggleRecord">
          {{ recorder.state.value === 'recording' ? '■ 停止' : recorder.state.value === 'requesting' ? '等待麦克风…' : '● 录音' }}
        </button>
        <span class="timer">{{ mmss(recorder.elapsedS.value) }} / {{ mmss(s.timeLimitS) }}</span>
        <p class="muted small">还可以录 {{ iv.remaining }} 段</p>
        <p v-if="recorder.state.value === 'busy'" class="error">另一个页面正在录音。</p>
        <p v-if="recorder.state.value === 'denied'" class="error">没有麦克风权限。iPhone：设置 → Safari → 麦克风，选"允许"，然后重新打开。</p>
        <p v-if="recorder.state.value === 'unsupported'" class="error">这个浏览器不支持录音。</p>
      </section>

      <p v-if="iv.message" class="error" role="alert">{{ iv.message }}</p>

      <section v-if="iv.rows.length" class="card">
        <h3>我的录音</h3>
        <TakeList :selected="selected" @update:selected="pick" :rows="iv.rows" :selectable="!iv.submitted" :source="iv.sourceFor"
          @retry="iv.retryLocal" @remove="iv.deleteLocal" @export="exportTake" />
        <p v-if="hasLocal" class="muted small">关掉 app 之后不会自动上传，请在 app 打开、联网时等它上传完。</p>
        <template v-if="!iv.submitted">
          <button class="submit primary" :disabled="!selectedTakeNo || iv.busy || recordingBusy || uploadWait" @click="iv.submit(selectedTakeNo!)">提交选中的这段</button>
          <p v-if="uploadWait" class="small muted" data-upload-wait>新录的一段还在上传，传完才能选它。
            <button v-if="selectedTakeNo" class="submit-anyway link" :disabled="iv.busy || recordingBusy" @click="iv.submit(selectedTakeNo)">不等了，提交第 {{ selectedTakeNo }} 段</button>
          </p>
          <p class="muted small">打卡算在服务器收到提交的那一天（凌晨 4 点分界）。</p>
        </template>
      </section>

      <section v-if="ev.pending.length" class="card pending-list" data-pending-list>
        <h3>待处理的回答（{{ ev.pending.length }}）</h3>
        <ul>
          <li v-for="p in ev.pending" :key="p.evaluationId" data-pending-row>
            <button class="open link" :class="{ attention: !hidden(p.questionId) && stateOf(p, p.evaluationId).attention }" :disabled="hidden(p.questionId)"
              :aria-expanded="isOpen(p.evaluationId) && !hidden(p.questionId)" @click="togglePending(p.evaluationId)">{{ p.day }} · <template v-if="hidden(p.questionId)">提交后可以查看</template><template v-else>{{ stateOf(p, p.evaluationId).label }}<template v-if="stateOf(p, p.evaluationId).attention"> · 需要处理</template></template></button>
            <p class="muted small">{{ p.questionText }}</p>
            <EvaluationCard v-if="isOpen(p.evaluationId) && !hidden(p.questionId)" :session-id="p.sessionId" :take-nos="p.takeNos" />
          </li>
        </ul>
      </section>

      <FoldCard v-if="earlierEval" data-earlier-evaluation :title="`上一场练习记录（${earlierEval.day}）`" :summary="earlierEval.questionText"
        :status="earlierState!.label" :attention="earlierState!.attention" :open="isOpen(earlierEval.id)" @toggle="toggleEarlier(earlierEval.id)">
        <EvaluationCard :session-id="earlierEval.sessionId" :take-nos="earlierEval.takeNos" />
      </FoldCard>

      <template v-if="iv.submitted">
        <p class="card done">已提交 ✓（第 {{ s.selectedTakeNo }} 段）</p>
        <EvaluationCard v-if="ev.currentId === s.evaluationId" :session-id="s.id" :take-nos="confirmedTakeNos" />
      </template>
    </template>
  </section>
</template>

<style scoped>
h2 { font-size: 1.15rem; margin: 4px 0 12px; line-height: 1.4; }
h3 { margin: 0 0 8px; font-size: 1rem; }
.small { font-size: 0.85rem; }
.row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
.modes { display: flex; gap: 6px; flex-wrap: wrap; }
.modes button { padding: 6px 10px; }
.modes button.on { border-color: var(--accent); background: var(--accent-soft); }
.recorder { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
.recorder p { flex-basis: 100%; margin: 0; }
.record { min-width: 120px; min-height: 48px; }
.timer { font-variant-numeric: tabular-nums; font-size: 1.1rem; }
.submit { margin-top: 12px; width: 100%; min-height: 48px; }
.warn { border-color: var(--accent); }
.done { font-weight: 600; }
.pending-list ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.pending-list p { margin: 2px 0 0; }
.open.attention { color: var(--danger); font-weight: 600; }
.confirm-box { margin-top: 8px; }
.confirm-box p { margin: 0 0 6px; }
.repeat-tag { color: var(--accent); }
.hint { color: var(--accent); margin: 6px 0 0; }
</style>
