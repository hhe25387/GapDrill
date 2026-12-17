<script setup lang="ts">
import type { Advice } from '@shared/interview'
import FoldCard from './FoldCard.vue'
// Scores are left out on purpose, so they don't anchor the new attempt.
defineProps<{ day: string; advice: Advice[]; questionText: string; open: boolean }>()
defineEmits<{ toggle: [] }>()
</script>

<template>
  <FoldCard data-last-advice :title="`上次练这道题的建议（${day}）`" :summary="questionText" :status="`${advice.length} 条建议`"
    :open="open" @toggle="$emit('toggle')">
    <ol>
      <li v-for="a in advice" :key="a.quote">
        <p class="quote">“{{ a.quote }}”</p>
        <p>{{ a.problem }}</p>
        <p class="fix">→ {{ a.fix }}</p>
      </li>
    </ol>
  </FoldCard>
</template>

<style scoped>
ol { margin: 0; padding-left: 20px; }
li + li { margin-top: 10px; }
p { margin: 2px 0; }
.quote { font-style: italic; }
.fix { font-weight: 600; }
</style>
