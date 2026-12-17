<script setup lang="ts">
import { computed, ref } from 'vue'
import type { ScoreDimension } from '@shared/interview'
import { MAX_ATTEMPTS, useEvaluation } from '@/stores/evaluation'
import TranscriptView from './TranscriptView.vue'
import VocabularyList from './VocabularyList.vue'

const props = defineProps<{ sessionId: string; takeNos: number[] }>()
const ev = useEvaluation()
const v = computed(() => ev.view)
const DIMS: { key: ScoreDimension; label: string }[] = [
  { key: 'relevance', label: '切题' }, { key: 'structure', label: '结构' },
  { key: 'specificity', label: '具体' }, { key: 'language', label: '语言' },
]
const highlight = ref<{ start: number; end: number } | null>(null)
const transcriptOpen = ref(false)
function show(span: { start: number; end: number }) {
  highlight.value = span
  transcriptOpen.value = true
}
// Ending a step cannot be undone: one tap asks, the second ends.
const confirming = ref<'evaluate' | 'coach' | null>(null)
function end(step: 'evaluate' | 'coach') {
  confirming.value = null
  void ev.abandon(step)
}
const QUOTA_ADVICE = 'AI 额度已用完。请先充值，再点重新生成；充值前重试不会成功，还会占用尝试次数'
const otherTakes = computed(() => props.takeNos.filter((n) => n !== v.value?.takeNo))
</script>

<template>
  <section class="card evaluation" data-evaluation>
    <h3>这次的评价</h3>
    <template v-if="!v || v.status === 'pending' || v.status === 'processing'">
      <p class="muted">{{ v && v.transcript == null ? '正在转写…' : '正在评分…' }}</p>
      <p class="muted small">已经提交并打卡，评分不影响打卡。</p>
      <button v-if="v && v.status === 'pending' && !ev.running" class="continue" @click="ev.continueRun()">继续评分</button>
    </template>

    <p v-else-if="v.status === 'insufficient' || v.status === 'abandoned'">{{ v.userMessage }}</p>

    <template v-else-if="v.status === 'invalid' || v.status === 'error'">
      <p role="alert">{{ v.userMessage }}</p>
      <template v-if="v.errorCode === 'invalid_input'">
        <button v-for="n in otherTakes" :key="n" class="reselect" :disabled="ev.busy || ev.budgetUsed" @click="ev.reselect(sessionId, n)">改选第 {{ n }} 段</button>
        <p v-if="!otherTakes.length" class="muted small">没有其他录音可改选，这次无法评分。</p>
      </template>
      <!-- Retrying an unreadable take would send the same file again. -->
      <button v-if="v.errorCode !== 'invalid_input'" class="retry" :disabled="ev.busy || ev.budgetUsed" @click="ev.retry('evaluate')">重试</button>
      <p v-if="ev.budgetUsed" class="muted small">已经尝试 {{ MAX_ATTEMPTS }} 次了，需要处理：可以结束这次评价。</p>
      <template v-if="confirming === 'evaluate'">
        <p class="small">结束后这次不再评分，也不计分；打卡不受影响。如果这道题已经在复练计划里，之后可以继续复练；第一次回答不会进入复练。</p>
        <button class="end-confirm" :disabled="ev.busy" @click="end('evaluate')">确定结束</button>
        <button class="link" @click="confirming = null">先不结束</button>
      </template>
      <button v-else class="end link" :disabled="ev.busy" @click="confirming = 'evaluate'">结束这次评价</button>
    </template>

    <template v-else-if="v.scores">
      <ul class="dims">
        <li v-for="d in DIMS" :key="d.key" :data-dim="d.key">
          <span class="label">{{ d.label }}</span><strong class="score">{{ v.scores[d.key] }}</strong><span class="muted small">/ 5</span>
          <button v-if="v.quotes?.[d.key]" class="quote link" @click="show(v.quotes[d.key])">“{{ v.quotes[d.key].text }}”</button>
        </li>
      </ul>
      <p class="muted small" data-overall>总分 {{ v.overall }}（仅供参考）</p>

      <div v-if="v.weaknesses.length" data-weaknesses>
        <p class="label">这次出现的问题</p>
        <ul><li v-for="w in v.weaknesses" :key="w.tag">{{ w.nameZh }}：“{{ w.evidence }}”</li></ul>
      </div>

      <div class="advice">
        <p class="label">下次怎么改</p>
        <p v-if="v.coachingStatus === 'pending' || v.coachingStatus === 'processing'" class="muted">正在生成建议…</p>
        <button v-if="v.coachingStatus === 'pending' && !ev.running" class="continue" @click="ev.continueRun()">继续生成建议</button>
        <template v-else-if="v.coachingStatus === 'error' || v.coachingStatus === 'invalid'">
          <p>建议生成失败</p>
          <p v-if="v.coachErrorCode === 'quota'" class="muted small">{{ QUOTA_ADVICE }}</p>
          <button class="regen" :disabled="ev.busy || ev.adviceBudgetUsed" @click="ev.retry('coach')">重新生成建议</button>
          <p v-if="ev.adviceBudgetUsed" class="muted small">已经尝试 {{ MAX_ATTEMPTS }} 次了，需要处理：可以不要这次的建议。</p>
          <template v-if="confirming === 'coach'">
            <p class="small">结束后这次不再生成建议，分数和打卡不受影响。</p>
            <button class="end-confirm" :disabled="ev.busy" @click="end('coach')">确定结束</button>
            <button class="link" @click="confirming = null">先不结束</button>
          </template>
          <button v-else class="end-advice link" :disabled="ev.busy" @click="confirming = 'coach'">不要这次的建议</button>
        </template>
        <p v-else-if="v.coachingStatus === 'abandoned'" class="muted">这次没有生成建议。</p>
        <ol v-else-if="v.advice" data-advice>
          <li v-for="a in v.advice" :key="a.quote">
            <button class="quote link" @click="show(a)">“{{ a.quote }}”</button>
            <p>{{ a.problem }}</p>
            <p class="fix">→ {{ a.fix }}</p>
          </li>
        </ol>
        <p v-if="v.coachingStatus === 'valid' && v.memoryUsed?.length" class="muted small" data-memory-used>
          参考了你记录的：{{ v.memoryUsed.map((m) => `「${m.title}」`).join('、') }}
        </p>
      </div>
      <!-- No field: an older answer, which has none. The status tells "nothing to suggest" from "could not generate". -->
      <VocabularyList v-if="v.coachingStatus === 'valid' && v.vocabulary" :result="v.vocabulary" :transcript="v.transcript" @show="show" />
    </template>

    <p v-if="ev.message" class="muted small">{{ ev.message }}</p>
    <TranscriptView v-if="v?.transcript" v-model:open="transcriptOpen" :text="v.transcript" :highlight="highlight" />
  </section>
</template>

<style scoped>
h3 { margin: 0 0 8px; font-size: 1rem; }
.small { font-size: 0.85rem; }
.label { margin: 12px 0 4px; font-weight: 600; }
.dims { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.dims li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 6px; }
.score { font-size: 1.2rem; }
.quote { text-align: left; font-style: italic; flex-basis: 100%; }
ol, ul { margin: 0; padding-left: 20px; }
.advice li + li { margin-top: 10px; }
.advice p { margin: 2px 0; }
.fix { font-weight: 600; }
button.reselect, button.retry, button.regen { margin: 6px 6px 0 0; }
</style>
