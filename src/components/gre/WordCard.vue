<script setup lang="ts">
import { computed } from 'vue'
import { highlight, splitExample, synonyms, zhMeanings } from '@shared/greText'
import { useSpeech } from '@/composables/useSpeech'
import AppIcon from '@/components/AppIcon.vue'
import type { CardWord } from '@/services/gre'

const props = defineProps<{ word: CardWord; side: 'front' | 'back' }>()
const { supported, speak } = useSpeech()

const example = computed(() => splitExample(props.word.example))
const parts = computed(() => highlight(example.value.en, props.word.word))
const meanings = computed(() => zhMeanings(props.word.def_zh))
const syns = computed(() => synonyms(props.word.roots))
</script>

<template>
  <article class="word-card" :class="side">
    <header class="head">
      <h2 class="word">{{ word.word }}</h2>
      <p class="phon">
        <span v-if="word.phonetic">{{ word.phonetic }}</span>
        <button v-if="supported" class="speak" aria-label="Play pronunciation" @click="speak(word.word)"><AppIcon name="sound" :size="20" /></button>
      </p>
    </header>

    <template v-if="side === 'back'">
      <section class="meaning">
        <span class="pos">{{ word.pos }}.</span>
        <span v-for="m in meanings" :key="m" class="zh">{{ m }}</span>
        <p class="en">{{ word.def_en }}</p>
      </section>

      <section v-if="example.en" class="example">
        <p class="ex-en">
          <template v-for="(p, i) in parts" :key="i"><strong v-if="p.hit">{{ p.text }}</strong><template v-else>{{ p.text }}</template></template>
          <button v-if="supported" class="speak small" aria-label="Play example" @click="speak(example.en)"><AppIcon name="sound" :size="16" /></button>
        </p>
        <p v-if="example.zh" class="ex-zh">{{ example.zh }}</p>
      </section>

      <p v-if="syns.length" class="syns">
        <span class="label">近义</span>
        <span v-for="s in syns" :key="s" class="chip">{{ s }}</span>
      </p>
    </template>
  </article>
</template>

<style scoped>
.word-card { display: flex; flex-direction: column; gap: 16px; padding: 22px 20px; border-radius: 22px; }
.front { background: var(--sun); color: var(--on-color); min-height: 320px; justify-content: center; align-items: center; text-align: center; transform: rotate(-1.5deg); }
.back { background: var(--surface); box-shadow: inset 0 0 0 2px var(--sun); animation: flip 0.32s var(--out); }
@keyframes flip { from { transform: rotateY(82deg); } }
.word { font-size: clamp(2.3rem, 11vw, 3rem); font-weight: 800; letter-spacing: -0.02em; line-height: 1.1; margin: 0; overflow-wrap: anywhere; }
.phon { display: flex; align-items: center; gap: 8px; margin: 6px 0 0; font-size: 1.05rem; }
.front .phon { justify-content: center; }
.back .phon { color: var(--muted); }
.speak { display: inline-grid; place-items: center; width: 40px; height: 40px; padding: 0; border: none; border-radius: 50%; background: var(--on-color); color: var(--sun); }
.back .speak { background: var(--sun-soft); color: var(--text); }
.speak.small { width: 30px; height: 30px; margin-left: 6px; vertical-align: middle; }
.meaning { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; }
.pos { color: var(--muted); }
.zh { font-size: 1.3rem; font-weight: 700; }
.en { flex-basis: 100%; margin: 2px 0 0; color: var(--muted); font-size: 0.95rem; }
.example { background: var(--sun-soft); border-radius: 16px; padding: 12px 14px; }
.ex-en { font-size: 1.05rem; line-height: 1.5; margin: 0 0 4px; }
.ex-en strong { background: var(--sun); color: var(--on-color); border-radius: 4px; padding: 0 2px; }
.ex-zh { color: var(--muted); font-size: 0.9rem; margin: 0; }
.syns { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 0; }
.label { color: var(--muted); font-size: 0.85rem; }
.chip { background: var(--sun-soft); border-radius: 999px; padding: 1px 10px; font-size: 0.92rem; }
</style>
