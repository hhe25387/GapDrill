<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ text: string; highlight: { start: number; end: number } | null }>()
const open = defineModel<boolean>('open', { default: false })
const parts = computed(() => {
  const h = props.highlight
  if (!h || h.start < 0 || h.end > props.text.length || h.start >= h.end) return { before: props.text, mark: '', after: '' }
  return { before: props.text.slice(0, h.start), mark: props.text.slice(h.start, h.end), after: props.text.slice(h.end) }
})
</script>

<template>
  <details class="transcript" data-transcript :open="open" @toggle="open = ($event.target as HTMLDetailsElement).open">
    <summary>文字稿</summary>
    <p>{{ parts.before }}<mark v-if="parts.mark">{{ parts.mark }}</mark>{{ parts.after }}</p>
  </details>
</template>

<style scoped>
.transcript summary { cursor: pointer; font-weight: 600; }
.transcript p { margin: 8px 0 0; line-height: 1.6; white-space: pre-wrap; }
mark { background: var(--accent-soft); color: inherit; border-radius: 3px; }
</style>
