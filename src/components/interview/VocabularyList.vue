<script setup lang="ts">
import type { VocabularyResult } from '@shared/interview'
import { sentenceAround } from '@shared/quote'
defineProps<{ result: VocabularyResult; transcript: string | null }>()
defineEmits<{ show: [{ start: number; end: number }] }>()
</script>

<template>
  <div class="vocabulary" data-vocabulary>
    <p class="label">可学习的词与短语</p>
    <p v-if="result.status === 'unavailable'" class="muted small">这次没能生成可用的推荐，这不代表用词有问题。</p>
    <p v-else-if="!result.items.length" class="muted small">这次没有要推荐的词或短语。</p>
    <template v-else>
      <ol>
        <li v-for="x in result.items" :key="x.id">
          <p class="pair">
            <button class="source link wrap" @click="$emit('show', x)">{{ x.source }}</button>
            <span class="muted" aria-hidden="true"> → </span>
            <strong class="suggestion wrap">{{ x.suggestion }}</strong>
          </p>
          <p class="note wrap small">{{ x.note }}</p>
          <p v-if="transcript" class="context wrap muted small">原文：{{ sentenceAround(transcript, x.start, x.end) }}</p>
        </li>
      </ol>
      <p v-if="result.status === 'partial'" class="muted small" data-vocabulary-partial>另有候选没有通过检查，没有显示。</p>
    </template>
  </div>
</template>

<style scoped>
.label { margin: 12px 0 4px; font-weight: 600; }
.small { font-size: 0.85rem; }
ol { margin: 0; padding-left: 20px; }
li + li { margin-top: 10px; }
p { margin: 2px 0; }
.source { text-align: left; font-style: italic; }
.wrap { overflow-wrap: anywhere; }
</style>
