<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useDay } from '@/stores/day'
import { progressService, type GreStats as Stats } from '@/services/progress'
import { computeStats, type DayLog } from '@shared/checkin'
import WeekGrid from '@/components/progress/WeekGrid.vue'
import MonthCalendar from '@/components/progress/MonthCalendar.vue'
import GreStats from '@/components/progress/GreStats.vue'
import { t } from '@/i18n'

const day = useDay()
const logs = ref<DayLog[]>([])
const gre = ref<Stats | null>(null)
const greError = ref(false)
const logsError = ref(false)

const today = computed(() => day.state?.day)
const stats = computed(() => (today.value ? computeStats(logs.value, today.value) : null))

async function load() {
  logsError.value = false
  greError.value = false
  if (!day.state) await day.load()
  const [l, g] = await Promise.allSettled([progressService.logs(), progressService.greStats()])
  if (l.status === 'fulfilled') logs.value = l.value
  else logsError.value = true
  if (g.status === 'fulfilled') gre.value = g.value
  else greError.value = true
}
onMounted(load)
</script>

<template>
  <section class="stack">
    <h1>{{ t('progress') }}</h1>
    <div v-if="day.error || logsError" class="card stack" role="alert">
      <p class="error">Couldn't load your progress.</p>
      <button @click="load">Retry</button>
    </div>
    <div v-if="stats" class="card summary">
      <div data-stat="activeDays"><span class="muted">{{ t('activeDays') }}</span><strong>{{ stats.activeDays }}</strong></div>
      <div data-stat="goalDays"><span class="muted">{{ t('goalDays') }}</span><strong>{{ stats.goalDays }}</strong></div>
      <div data-stat="streak"><span class="muted">{{ t('streak') }}</span><strong>{{ stats.streak }}</strong></div>
    </div>
    <div v-if="today" class="card">
      <h2>{{ t('thisWeek') }}</h2>
      <WeekGrid :logs="logs" :today="today" />
    </div>
    <div v-if="today" class="card">
      <h2>{{ t('calendar') }}</h2>
      <MonthCalendar :logs="logs" :today="today" />
    </div>
    <div class="card">
      <h2>{{ t('gre') }}</h2>
      <GreStats v-if="gre" :stats="gre" />
      <p v-else-if="greError" class="error" role="alert">Couldn't load GRE stats.</p>
    </div>
  </section>
</template>

<style scoped>
h2 { font-size: 1.1rem; margin: 0 0 12px; }
.summary { display: flex; justify-content: space-around; text-align: center; }
.summary div { display: flex; flex-direction: column; }
.summary strong { font-size: 1.5rem; }
</style>
