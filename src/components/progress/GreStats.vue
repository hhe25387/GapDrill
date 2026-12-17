<script setup lang="ts">
import { computed } from 'vue'
import { RULES } from '@shared/rules'
import type { GreStats } from '@/services/progress'
import { t } from '@/i18n'

const props = defineProps<{ stats: GreStats }>()

const median = computed(() => {
  const s = props.stats.groupMedianSec
  return s == null ? t('noData') : s < 90 ? `${Math.round(s)} 秒` : `${(s / 60).toFixed(1)} 分钟`
})
const maxBacklog = computed(() => Math.max(1, ...props.stats.backlog.map((b) => b.dueAtOpen)))
const pct = (row: [number, number, number]) => {
  const n = row[0] + row[1] + row[2]
  return n ? row.map((x) => Math.round((100 * x) / n)) : null
}
const interval = (step: number) => RULES.GRE_INTERVALS_DAYS[step]
</script>

<template>
  <div class="stack">
    <dl class="grid">
      <div><dt>{{ t('learned') }}</dt><dd>{{ stats.learned }}</dd></div>
      <div><dt>{{ t('longTerm') }}</dt><dd>{{ stats.longTerm }}</dd></div>
      <div><dt>{{ t('dueToday') }}</dt><dd data-due>{{ stats.dueRemaining }}</dd></div>
      <div><dt>每组用时（中位数）</dt><dd data-median>{{ median }}</dd></div>
    </dl>

    <div>
      <h3>到期时的首次回忆</h3>
      <p v-if="!stats.recallByStep.length" class="muted" data-recall-empty>{{ t('noData') }}</p>
      <table v-else class="recall">
        <thead><tr><th>等级</th><th>按时：忘 / 费劲 / 顺</th><th>过期：忘 / 费劲 / 顺</th></tr></thead>
        <tbody>
          <tr v-for="r in stats.recallByStep" :key="r.step" :data-step="r.step">
            <td>{{ r.step }}（{{ interval(r.step) }} 天）</td>
            <td>{{ r.onTime.join(' / ') }}<small v-if="pct(r.onTime)" class="muted"> · {{ pct(r.onTime)![0] }}% 忘</small></td>
            <td>{{ r.overdue.join(' / ') }}<small v-if="pct(r.overdue)" class="muted"> · {{ pct(r.overdue)![0] }}% 忘</small></td>
          </tr>
        </tbody>
      </table>
    </div>

    <div>
      <h3>积压（每天开始时的到期数，近 14 天）</h3>
      <p v-if="!stats.backlog.length" class="muted">{{ t('noData') }}</p>
      <div v-else class="spark" data-backlog>
        <i v-for="b in stats.backlog" :key="b.day" :title="`${b.day}: ${b.dueAtOpen}`" :style="{ height: `${(100 * b.dueAtOpen) / maxBacklog}%` }" />
      </div>
    </div>

    <p v-if="stats.legacyMc.attempts" class="muted" data-legacy>
      旧版选择题记录：{{ stats.legacyMc.correct }} / {{ stats.legacyMc.attempts }}（单独统计，不和回想混在一起）
    </p>
  </div>
</template>

<style scoped>
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; margin: 0; }
dt { color: var(--muted); font-size: 0.85rem; }
dd { margin: 0; font-size: 1.1rem; font-weight: 600; }
h3 { font-size: 0.95rem; margin: 0 0 8px; }
.recall { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
.recall th, .recall td { text-align: left; padding: 4px 6px; border-bottom: 1px solid var(--border); }
.recall th { color: var(--muted); font-weight: 400; }
.spark { display: flex; align-items: flex-end; gap: 3px; height: 48px; }
.spark i { flex: 1; min-height: 2px; background: var(--accent); border-radius: 2px 2px 0 0; }
</style>
