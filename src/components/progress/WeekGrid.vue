<script setup lang="ts">
import { computed } from 'vue'
import { weekGrid, type DayLog } from '@shared/checkin'
import { t } from '@/i18n'

const props = defineProps<{ logs: DayLog[]; today: string }>()
const grid = computed(() => weekGrid(props.logs, props.today))
const rows = computed(() => [
  { key: 'interview' as const, label: '🎤' },
  { key: 'gre' as const, label: '📚' },
  { key: 'material' as const, label: '💡' },
])
const dow = ['M', 'T', 'W', 'T', 'F', 'S', 'S']
</script>

<template>
  <table class="week" :aria-label="t('thisWeek')">
    <thead><tr><th /><th v-for="(d, i) in dow" :key="i">{{ d }}</th></tr></thead>
    <tbody>
      <tr v-for="r in rows" :key="r.key">
        <th>{{ r.label }}</th>
        <td v-for="c in grid" :key="c.day" :class="{ on: c[r.key], today: c.day === today }" />
      </tr>
    </tbody>
  </table>
</template>

<style scoped>
.week { border-collapse: separate; border-spacing: 4px; }
th { font-weight: 400; color: var(--muted); font-size: 0.8rem; }
td { width: 28px; height: 28px; border-radius: 6px; background: var(--border); }
td.on { background: var(--accent); }
td.today { outline: 2px solid var(--accent-soft); }
</style>
