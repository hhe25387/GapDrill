<script setup lang="ts">
import type { Grade } from '@shared/greSchedule'

defineProps<{ disabled?: boolean }>()
const emit = defineEmits<{ rate: [grade: Grade] }>()
const options: { grade: Grade; label: string; cls: string }[] = [
  { grade: 0, label: '忘了', cls: 'forgot' },
  { grade: 1, label: '有点费劲', cls: 'hard' },
  { grade: 2, label: '很顺', cls: 'easy' },
]
</script>

<template>
  <div class="rating">
    <button v-for="o in options" :key="o.grade" :class="['rate', o.cls]" :data-grade="o.grade" :disabled="disabled" @click="emit('rate', o.grade)">
      {{ o.label }}
    </button>
  </div>
</template>

<style scoped>
.rating { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.rate { min-height: 54px; padding: 8px 4px; font-size: 1rem; font-weight: 800; border-radius: 18px; border-color: transparent; }
.forgot { background: var(--coral-soft); }
.hard { background: var(--sun-soft); }
.easy { background: var(--forest); color: var(--on-deep); }
</style>
