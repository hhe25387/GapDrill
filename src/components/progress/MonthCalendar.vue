<script setup lang="ts">
import { computed, ref } from 'vue'
import { isGoalComplete, type DayLog } from '@shared/checkin'
import { addDays } from '@shared/practiceDay'

const props = defineProps<{ logs: DayLog[]; today: string }>()
const selected = ref<string | null>(null)
const byDay = computed(() => new Map(props.logs.map((d) => [d.day, d])))

const month = computed(() => {
  const first = `${props.today.slice(0, 7)}-01`
  const pad = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7 // Monday-aligned
  const days: string[] = []
  for (let d = first; d.slice(0, 7) === first.slice(0, 7); d = addDays(d, 1)) days.push(d)
  return { pad, days }
})

// Shade: 0–2 goal parts done (interview, all GRE).
const level = (d?: DayLog) => (d ? Number(d.interviewDone) + Number(d.greDone) : 0)
const detail = computed(() => {
  const d = selected.value ? byDay.value.get(selected.value) : undefined
  return selected.value && {
    day: selected.value,
    items: [
      { key: 'interview', label: '🎤 Interview', done: !!d?.interviewDone },
      { key: 'gre', label: '📚 GRE', done: !!d?.greDone },
      { key: 'material', label: '💡 Materials', done: !!d?.materialActivity },
    ],
  }
})
</script>

<template>
  <div>
    <div class="cal">
      <span v-for="i in month.pad" :key="'p' + i" class="pad" />
      <button
        v-for="d in month.days" :key="d" :data-day="d" class="cell"
        :class="['l' + level(byDay.get(d)), { today: d === today, sel: d === selected }]"
        @click="selected = d">
        {{ Number(d.slice(8)) }}<span v-if="byDay.get(d) && isGoalComplete(byDay.get(d)!)">⭐</span>
        <i v-if="byDay.get(d)?.materialActivity" class="dot" />
      </button>
    </div>
    <div v-if="detail" data-detail class="detail">
      <strong>{{ detail.day }}</strong>
      <span v-for="it in detail.items" :key="it.key" :data-item="it.key" :class="{ done: it.done }">{{ it.done ? '✓' : '○' }} {{ it.label }}</span>
    </div>
  </div>
</template>

<style scoped>
.cal { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }
.cell { position: relative; padding: 6px 0; font-size: 0.85rem; border-radius: 8px; background: var(--surface); }
.cell.l1 { background: var(--accent-soft); }
.cell.l2 { background: var(--accent); color: var(--surface); }
.cell.today { outline: 2px solid var(--accent); }
.cell.sel { box-shadow: 0 0 0 2px var(--text) inset; }
.dot { position: absolute; bottom: 3px; left: 50%; width: 4px; height: 4px; margin-left: -2px; border-radius: 50%; background: var(--star); }
.detail { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 12px; }
.detail .done { color: var(--accent); }
</style>
