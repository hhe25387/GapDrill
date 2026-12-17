<script setup lang="ts">
import { nextTick, onUnmounted, ref } from 'vue'
import type { Row } from '@/stores/interview'

const props = defineProps<{ rows: Row[]; selectable: boolean; source: (r: Row) => Promise<string> }>()
const selected = defineModel<string | null>('selected', { default: null })
const emit = defineEmits<{ retry: [id: string]; remove: [id: string]; export: [id: string] }>()

// One <audio> for the whole list, so only one take plays at a time.
const audio = ref<HTMLAudioElement | null>(null)
const src = ref<string | undefined>()
const playing = ref<string | null>(null)
const failed = ref<string | null>(null)
const failedName = ref('')

// Local takes play from object URLs; release the previous one when switching.
const release = () => { if (src.value?.startsWith('blob:')) URL.revokeObjectURL(src.value) }
onUnmounted(release)

async function play(r: Row) {
  failed.value = null
  audio.value?.pause()
  try {
    const next = await props.source(r)
    release()
    src.value = next
    playing.value = r.key
    await nextTick()
    await audio.value?.play()
  } catch (e) {
    failed.value = r.key
    failedName.value = (e as Error)?.name ?? ''
  }
}

const REASONS: Record<string, string> = {
  other_device: '这次练习在另一台设备上', take_limit: '已经有 3 段录音了', invalid: '这段录音无法上传', submitted: '已经提交过了',
}
function statusText(r: Row): string {
  if (r.kind === 'cloud') return '已上传'
  if (r.status === 'needs_attention') return REASONS[r.reason ?? 'invalid']
  return r.status === 'uploading' ? '上传中…' : '等待上传'
}
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`
</script>

<template>
  <ul class="takes">
    <li v-for="(r, i) in rows" :key="r.key" :data-take="r.key" :class="{ playing: playing === r.key }">
      <label class="pick">
        <input v-if="selectable && r.kind === 'cloud'" type="radio" name="take" :value="r.key" v-model="selected" />
        <span class="name">{{ r.kind === 'cloud' ? `第 ${r.takeNo} 段` : `未上传 ${i + 1}` }}</span>
        <span class="muted">{{ mmss(r.durationS) }} · {{ statusText(r) }}</span>
      </label>
      <p v-if="r.kind === 'local'" class="muted small">只在这台设备上</p>
      <div class="actions">
        <button class="play" @click="play(r)">▶ 播放</button>
        <template v-if="r.kind === 'local' && r.status !== 'uploading'">
          <button v-if="r.status === 'needs_attention'" class="retry" @click="emit('retry', r.key)">重试</button>
          <button class="export" @click="emit('export', r.key)">导出</button>
          <button class="delete" @click="emit('remove', r.key)">删除</button>
        </template>
      </div>
      <p v-if="r.kind === 'local' && r.lastError" class="muted small" data-upload-error>上次上传失败：{{ r.lastError }}</p>
      <p v-if="failed === r.key" class="error small">播放失败，请检查网络<template v-if="failedName">（{{ failedName }}）</template></p>
    </li>
  </ul>
  <audio ref="audio" :src="src" controls preload="none" :hidden="!playing" @ended="playing = null" />
</template>

<style scoped>
.takes { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.takes li { border: 1px solid var(--border); border-radius: 10px; padding: 10px; }
.takes li.playing { border-color: var(--accent); }
.pick { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.name { font-weight: 600; }
.actions { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.actions button { padding: 6px 12px; }
.small { font-size: 0.85rem; margin: 4px 0 0; }
audio { width: 100%; margin-top: 8px; }
</style>
