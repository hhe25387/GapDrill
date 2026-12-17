<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { MEMORY_KIND_ZH, MEMORY_ORIGIN_ZH, waitsForReview, type MemoryItem, type MemoryKind, type MemorySource, type Performance } from '@shared/memory'
import { memoryService } from '@/services/memory'

const items = ref<MemoryItem[]>([])
const sources = ref<MemorySource[]>([])
const performance = ref<Performance | null>(null)
const bodies = ref<Record<string, string>>({})
const recentStories = ref<string[]>([])
const loadFailed = ref(false)
const note = ref('')
const saving = ref(false)
const message = ref('')
// resolve: bringing back a paused item (plan done, conflict): the text is checked first, and the facts it now
// contains are folded in (absorb), so old and new versions are not read together again (review B1).
const editing = reactive<{ id: string | null; title: string; summary: string; kind: MemoryKind; keywords: string; keywordsTouched: boolean; resolve: boolean; absorb: string[] }>(
  { id: null, title: '', summary: '', kind: 'experience', keywords: '', keywordsTouched: false, resolve: false, absorb: [] })
const confirmingDelete = ref<string | null>(null)

const KINDS: MemoryKind[] = ['background', 'experience', 'idea', 'preference']
// One list of groups, so editing, facts and buttons work the same in every group (review M2).
const groups = computed(() => [
  ...(items.value.some(waitsForReview)
    ? [{ key: 'review', title: `待核对（${items.value.filter(waitsForReview).length}）`, review: true, items: items.value.filter(waitsForReview) }] : []),
  ...KINDS.map((k) => ({ key: k, title: MEMORY_KIND_ZH[k], review: false, items: items.value.filter((i) => i.kind === k && !waitsForReview(i)) })),
])
const working = computed(() => sources.value.some((s) => s.status === 'pending' || s.status === 'processing'))

const SOURCE_STATUS: Record<MemorySource['status'], string> = { pending: '等待整理', processing: '整理中', done: '已整理', error: '整理失败' }
const REASON: Record<string, string> = {
  from_answer: '来自你的一次回答，转写可能有误。核对前只用于出题和准备卡，不用于答后指导；30 天没核对就不再用于出题。',
  uncertain: 'AI 不确定。核对前不会被使用。',
  conflict: '后来的记录和这里说的不一致（见下方“后来补充”）。核对前暂停使用：请改成正确的说法，再确认。',
  plan_done: '这个计划可能已经完成了（见下方“后来补充”）。核对前暂停使用：确认时先改成现在的情况。',
}
const reasonText = (i: MemoryItem) => REASON[i.reviewReason ?? 'uncertain']
const storyCounts = computed(() => {
  const n = new Map<string, number>()
  for (const t of recentStories.value) n.set(t, (n.get(t) ?? 0) + 1)
  return [...n.entries()].sort((a, b) => b[1] - a[1])
})
const mute = (tag: string, on: boolean) => act(() => memoryService.mute(tag, on))

async function load() {
  loadFailed.value = false
  try {
    const [i, s, p, r] = await Promise.all([memoryService.items(), memoryService.sources(), memoryService.performance(), memoryService.recentQuestionStories()])
    items.value = i
    sources.value = s
    performance.value = p
    recentStories.value = r
    // The original text behind what waits for review, so a check takes one look.
    const ids = i.flatMap((x) => [...(x.status === 'needs_review' && x.originSourceId ? [x.originSourceId] : []),
      ...x.facts.filter((f) => f.status === 'needs_review').map((f) => f.sourceId)])
    bodies.value = await memoryService.bodies([...new Set(ids)]).catch(() => ({}))
  } catch {
    loadFailed.value = true
  }
}
/** Extracts whatever is waiting, then shows the result. Errors stay on the sources, with a retry button. */
async function process(sourceId?: string) {
  try {
    await memoryService.process(sourceId)
  } catch {
    message.value = '整理没完成，原文已保存，稍后会再试。'
  }
  await load()
}
onMounted(async () => {
  await load()
  if (!loadFailed.value && sources.value.some((s) => s.status !== 'done')) await process()
})

async function saveNote() {
  const body = note.value.trim()
  if (!body || saving.value) return
  saving.value = true
  message.value = ''
  try {
    const s = await memoryService.add('note', body)
    note.value = ''
    message.value = '已保存。正在整理…'
    await load()
    await process(s?.id)
    message.value = ''
  } catch {
    message.value = '保存失败，内容还在输入框里，可以再试一次。'
  } finally {
    saving.value = false
  }
}
async function retry(s: MemorySource) {
  await memoryService.retry(s.id)
  await process(s.id)
}
function startEdit(i: MemoryItem) {
  Object.assign(editing, { id: i.id, title: i.title, summary: i.summary, kind: i.kind, keywords: i.keywords.join(', '), keywordsTouched: false, resolve: false, absorb: [] })
}
/** A finished plan starts from what was added and becomes an experience; a conflict starts from the current text. */
function startResolve(i: MemoryItem) {
  const done = i.reviewReason === 'plan_done'
  Object.assign(editing, { id: i.id, title: i.title, summary: done ? (i.facts.at(-1)?.text ?? i.summary) : i.summary, kind: done ? 'experience' : i.kind,
    keywords: i.keywords.join(', '), keywordsTouched: false, resolve: true, absorb: i.facts.map((f) => f.sourceId) })
}
/** Closes the form only after the save worked; a failure keeps what was typed. Untouched keywords are rebuilt on the server. */
async function saveEdit() {
  if (!editing.id || !editing.title.trim() || !editing.summary.trim()) return
  const patch = { title: editing.title, summary: editing.summary, kind: editing.kind,
    ...(editing.keywordsTouched ? { keywords: editing.keywords.split(/[,，]/).map((k) => k.trim()).filter(Boolean) } : {}),
    ...(editing.resolve ? { status: 'active' as const, absorbFacts: editing.absorb } : {}) }
  try {
    await memoryService.update(editing.id, patch)
  } catch {
    message.value = '没有保存成功，改的内容还在，可以再试一次。'
    return
  }
  editing.id = null
  message.value = ''
  await load()
}
async function act(fn: () => Promise<unknown>) {
  try {
    await fn()
  } catch {
    message.value = '没有保存成功，请再试一次。'
  }
  await load()
}
const setStatus = (i: MemoryItem, status: 'active' | 'disabled') => act(() => memoryService.update(i.id, { status }))
const setFact = (i: MemoryItem, sourceId: string, action: 'confirm' | 'remove') => act(() => memoryService.fact(i.id, sourceId, action))
async function remove(id: string) {
  confirmingDelete.value = null
  await act(() => memoryService.remove(id))
}
</script>

<template>
  <section class="stack memory">
    <h1>我的记忆</h1>
    <p class="muted small">这里的内容只在你的账号里，用来出题、提醒你可以讲哪段经历，以及答后指导。评分只看当次回答，不读这里。</p>

    <div class="card stack" data-note>
      <label for="note">随手记：一段经历、一个想法，或你希望怎样被指导</label>
      <textarea id="note" v-model="note" rows="4" maxlength="4000" placeholder="例如：上学期和两个朋友用 Unity 做了一个节奏游戏，我负责判定节拍的代码……" />
      <button class="primary" :disabled="saving || !note.trim()" @click="saveNote">保存</button>
      <p v-if="message" class="muted small" role="status">{{ message }}</p>
    </div>

    <div v-if="loadFailed" class="card stack" role="alert">
      <p class="error">记忆没有加载出来。</p>
      <button @click="load">重试</button>
    </div>

    <template v-else>
      <div v-for="g in groups" :key="g.key" class="card stack" v-bind="g.review ? { 'data-review': '' } : { 'data-kind': g.key }">
        <h2>{{ g.title }}</h2>
        <p v-if="g.review" class="muted small">有空时看看：确认、改一改，或者停用。不处理也不会影响练习。</p>
        <p v-else-if="!g.items.length" class="muted small">还没有。</p>
        <article v-for="i in g.items" :key="i.id" class="item" :class="{ off: i.status === 'disabled' }" :data-item="i.id">
          <template v-if="editing.id === i.id">
            <input v-model="editing.title" maxlength="120" aria-label="标题" />
            <textarea v-model="editing.summary" rows="3" maxlength="1000" aria-label="内容" />
            <select v-model="editing.kind" aria-label="类型"><option v-for="x in KINDS" :key="x" :value="x">{{ MEMORY_KIND_ZH[x] }}</option></select>
            <label class="small">检索关键词（英文，逗号分隔；不改就按新内容重新生成）
              <input v-model="editing.keywords" aria-label="检索关键词" @input="editing.keywordsTouched = true" />
            </label>
            <fieldset v-if="editing.resolve && i.facts.length" class="absorb small">
              <legend>已写进上面内容的补充（勾选的会合并，不再单独使用；原文保留）</legend>
              <label v-for="f in i.facts" :key="f.sourceId" class="check"><input v-model="editing.absorb" type="checkbox" :value="f.sourceId" /> {{ f.text }}</label>
            </fieldset>
            <div class="row">
              <button class="primary save-edit" @click="saveEdit">{{ editing.resolve ? '保存并恢复使用' : '保存' }}</button>
              <button class="link" @click="editing.id = null">取消</button>
            </div>
          </template>
          <template v-else>
            <p class="title"><strong>{{ i.title }}</strong>
              <span v-if="g.review" class="tag">{{ MEMORY_KIND_ZH[i.kind] }}</span>
              <span v-if="i.status === 'disabled'" class="tag">{{ i.replacedAt ? '已被新档案替换' : '已停用' }}</span></p>
            <p class="wrap">{{ i.summary }}</p>
            <ul v-if="i.facts.length" class="facts small">
              <li v-for="f in i.facts" :key="f.sourceId" class="wrap" :data-fact="f.sourceId">
                后来补充：{{ f.text }}
                <template v-if="f.status === 'needs_review'">
                  <span class="muted">（待核对，{{ f.reason === 'from_answer' ? '来自一次回答' : 'AI 不确定或与原记录不一致' }}）</span>
                  <span v-if="bodies[f.sourceId]" class="muted source-text">原文：{{ bodies[f.sourceId] }}</span>
                  <button class="link confirm-fact" @click="setFact(i, f.sourceId, 'confirm')">确认</button>
                </template>
                <button class="link remove-fact" @click="setFact(i, f.sourceId, 'remove')">删除</button>
              </li>
            </ul>
            <p v-if="g.review && i.status === 'needs_review'" class="muted small">{{ reasonText(i) }}</p>
            <p v-else-if="g.review" class="muted small" data-facts-only>主内容已确认，有补充待核对：逐条确认或删除下面的补充。</p>
            <p v-if="g.review && i.originSourceId && bodies[i.originSourceId]" class="muted small wrap source-text" data-source-text>原文：{{ bodies[i.originSourceId] }}</p>
            <p v-else class="muted small">来源：{{ MEMORY_ORIGIN_ZH[i.origin] }}{{ i.editedAt ? ' · 你改过' : '' }}</p>
            <div class="row">
              <template v-if="g.review && i.status === 'needs_review'">
                <button v-if="i.reviewReason === 'plan_done'" class="confirm-done plan-done" @click="startResolve(i)">确认已完成，改为经历</button>
                <button v-else-if="i.reviewReason === 'conflict'" class="resolve" @click="startResolve(i)">改好后确认</button>
                <button v-else class="confirm" @click="setStatus(i, 'active')">确认</button>
              </template>
              <button class="link edit" @click="startEdit(i)">编辑</button>
              <button v-if="i.status === 'disabled'" class="link enable" @click="setStatus(i, 'active')">启用</button>
              <button v-else class="link disable" @click="setStatus(i, 'disabled')">停用</button>
              <template v-if="!g.review">
                <template v-if="confirmingDelete === i.id">
                  <button class="delete-confirm" @click="remove(i.id)">确定删除</button>
                  <button class="link" @click="confirmingDelete = null">先不删</button>
                </template>
                <button v-else class="link delete" @click="confirmingDelete = i.id">删除</button>
              </template>
            </div>
          </template>
        </article>
      </div>

      <div class="card stack" data-performance>
        <h2>练习表现</h2>
        <p v-if="!performance?.weaknesses.length" class="muted small">最近的回答里还没有反复出现的问题。</p>
        <ul v-else>
          <li v-for="w in performance.weaknesses" :key="w.tag" :data-weakness="w.tag">
            最近 {{ performance.window }} 次回答中，有 {{ w.count }} 道题出现「{{ w.nameZh }}」
            <button class="link mute" @click="mute(w.tag, true)">这条判断不准</button>
          </li>
        </ul>
        <p v-for="m in performance?.muted ?? []" :key="m.tag" class="muted small" :data-muted="m.tag">
          「{{ m.nameZh }}」已暂停到 {{ m.until.slice(0, 10) }}，不用于出题。<button class="link unmute" @click="mute(m.tag, false)">恢复</button>
        </p>
        <p class="muted small">这是最近的观察，不是对你的固定评价。由评分记录统计，同一道题反复练只算一次；每 4 道新题有 1 道不参考它。</p>
      </div>

      <div class="card stack" data-recent-stories>
        <h2>最近出题用到的经历</h2>
        <p v-if="!storyCounts.length" class="muted small">还没有。</p>
        <ul v-else><li v-for="[title, n] in storyCounts" :key="title">{{ title }}：{{ n }} 次</li></ul>
        <p class="muted small">最近 10 道题。同一段经历不会连续两道题都用；想换可以在面试页换题。</p>
      </div>

      <div class="card stack" data-sources>
        <h2>整理记录</h2>
        <p v-if="!sources.length" class="muted small">还没有。保存随手记、更新档案或答完一题后，会出现在这里。</p>
        <ul class="sources">
          <li v-for="s in sources" :key="s.id" :data-source="s.status">
            <span class="wrap">{{ MEMORY_ORIGIN_ZH[s.kind] }}：{{ s.body.slice(0, 60) }}{{ s.body.length > 60 ? '…' : '' }}</span>
            <span class="muted small">{{ SOURCE_STATUS[s.status] }}{{ s.status === 'done' ? `，新增 ${s.itemsAdded} 条` : '' }}</span>
            <button v-if="s.status === 'error'" class="link retry" @click="retry(s)">重试</button>
          </li>
        </ul>
        <p v-if="working" class="muted small">还有内容在整理。</p>
      </div>
    </template>
  </section>
</template>

<style scoped>
h2 { margin: 0; font-size: 1rem; }
.small { font-size: 0.85rem; }
p { margin: 0; }
.item { display: flex; flex-direction: column; gap: 4px; padding-top: 8px; border-top: 1px solid var(--line, #ddd); }
.item.off { opacity: 0.6; }
.title { display: flex; gap: 6px; align-items: baseline; flex-wrap: wrap; }
.tag { font-size: 0.75rem; padding: 0 6px; border-radius: 8px; background: var(--chip, #eee); }
.row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
.facts { margin: 0; padding-left: 18px; }
.sources { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px; }
.sources li { display: flex; flex-direction: column; }
.wrap { overflow-wrap: anywhere; }
.source-text { display: block; }
.absorb { border: 0; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; }
textarea, input, select { width: 100%; }
</style>
