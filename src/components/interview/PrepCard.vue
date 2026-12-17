<script setup lang="ts">
import type { PrepCard } from '@shared/interview'
import { MEMORY_ORIGIN_ZH } from '@shared/memory'
defineProps<{ card: PrepCard }>()
</script>

<template>
  <section class="card prep" data-prep>
    <h3>准备卡</h3>
    <p><strong>考察什么：</strong>{{ card.focus }}</p>
    <p class="label">建议结构</p>
    <ol><li v-for="s in card.structure" :key="s">{{ s }}</li></ol>
    <template v-if="card.materials?.length">
      <p class="label">可以考虑的经历</p>
      <ul data-materials>
        <li v-for="m in card.materials" :key="m.id" :data-material="m.why ?? 'related'">
          <strong>{{ m.title }}</strong><span v-if="m.kind === 'idea'" class="muted small">（计划，还没做）</span>
          <span v-if="m.summary" class="wrap">：{{ m.summary }}</span>
          <span class="muted small source">
            {{ m.why === 'question' ? '这道题参考了这条记录。' : '' }}来源：{{ MEMORY_ORIGIN_ZH[m.origin ?? 'note'] }}{{ m.needsReview ? '（待核对）' : '' }}
          </span>
        </li>
      </ul>
    </template>
    <p v-if="card.basis?.weakness" class="muted small" data-basis>
      结合了你最近 {{ card.basis.weakness.window }} 次回答中有 {{ card.basis.weakness.count }} 次「{{ card.basis.weakness.nameZh }}」的问题。
    </p>
    <template v-if="card.patterns.length">
      <p class="label">句型</p>
      <ul><li v-for="p in card.patterns" :key="p">{{ p }}</li></ul>
    </template>
  </section>
</template>

<style scoped>
h3 { margin: 0 0 8px; font-size: 1rem; }
.label { margin: 12px 0 4px; font-weight: 600; }
ol, ul { margin: 0; padding-left: 20px; }
p { margin: 0; }
.small { font-size: 0.85rem; }
.source { display: block; }
.wrap { overflow-wrap: anywhere; }
[data-basis] { margin-top: 8px; }
</style>
