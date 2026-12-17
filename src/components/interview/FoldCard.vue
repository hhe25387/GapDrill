<script setup lang="ts">
import { useId } from 'vue'
// The owner keeps `open`, so it survives this card leaving the page during a reload. Closed, the content is not in the page.
defineProps<{ title: string; summary?: string; status?: string; attention?: boolean; open: boolean }>()
defineEmits<{ toggle: [] }>()
const panelId = useId()
</script>

<template>
  <section class="card fold">
    <h3>
      <button type="button" class="fold-toggle" :aria-expanded="open" :aria-controls="open ? panelId : undefined" @click="$emit('toggle')">
        <span class="text">
          <span class="title">{{ title }}</span>
          <span v-if="summary" class="summary muted small">{{ summary }}</span>
          <span v-if="status" class="status small" :class="{ attention }" data-fold-status>{{ status }}<template v-if="attention"> · 需要处理</template></span>
        </span>
        <span class="chevron" :class="{ open }" aria-hidden="true">›</span>
      </button>
    </h3>
    <div v-if="open" :id="panelId" class="panel"><slot /></div>
  </section>
</template>

<style scoped>
h3 { margin: 0; font-size: 1rem; font-weight: normal; }
.fold-toggle { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; min-height: 44px; padding: 0; border: none; background: none; text-align: left; }
.fold-toggle:active:not(:disabled) { transform: none; }
.fold-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; }
.text { display: grid; gap: 2px; min-width: 0; }
.title { font-weight: 600; }
.summary { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 1; line-clamp: 1; overflow: hidden; overflow-wrap: anywhere; }
.small { font-size: 0.85rem; }
.status.attention { color: var(--danger); font-weight: 600; }
.chevron { flex: none; font-size: 1.3rem; line-height: 1; color: var(--muted, inherit); transition: transform 0.15s; }
.chevron.open { transform: rotate(90deg); }
.panel { margin-top: 10px; }
</style>
