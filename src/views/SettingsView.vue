<script setup lang="ts">
import { computed, reactive, ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { RULES } from '@shared/rules'
import { useProfile } from '@/stores/profile'
import { useSession } from '@/stores/session'
import { localTakes, type LocalTake } from '@/local/takes'
import { syncAll } from '@/local/sync'
import { downloadFile } from '@/local/download'
import { t } from '@/i18n'

const profileStore = useProfile()
const session = useSession()
const form = reactive({ use_memory: true, gre_new_per_day: 5, timezone: 'UTC', ui_lang: 'en' as 'en' | 'zh', feedback_lang: 'zh' as 'en' | 'zh', resume_text: '', background: '', target_roles: '' })
const router = useRouter()
const status = ref<'' | 'saving' | 'saved' | 'error'>('')
const loaded = ref(false)
const loadFailed = ref(false)
const zones = computed(() => {
  const all = Intl.supportedValuesOf('timeZone')
  return all.includes(form.timezone) ? all : [form.timezone, ...all]
})

async function load() {
  loadFailed.value = false
  try {
    if (!profileStore.profile) await profileStore.load()
  } catch {
    loadFailed.value = true
    return
  }
  const p = profileStore.profile!
  Object.assign(form, { use_memory: p.use_memory ?? true, gre_new_per_day: p.gre_new_per_day, timezone: p.timezone, ui_lang: p.ui_lang, feedback_lang: p.feedback_lang, resume_text: p.resume_text, background: p.background, target_roles: p.target_roles })
  loaded.value = true
}
onMounted(load)

// Recordings still only on this device must not be lost silently at sign-out (spec §11.3).
const unsynced = ref<LocalTake[] | null>(null)
// Synced takes are deleted locally, so everything still listed is not on the server yet.
const pendingTakes = async () => (session.user ? await localTakes.list(session.user.id) : [])

async function signOut() {
  const left = await pendingTakes()
  if (left.length) { unsynced.value = left; return }
  await finishSignOut()
}
async function finishSignOut() {
  unsynced.value = null
  await session.signOut()
  router.replace('/login')
}
async function syncThenSignOut() {
  await syncAll(session.user!.id)
  const left = await pendingTakes()
  if (left.length) unsynced.value = left
  else await finishSignOut()
}
async function exportOne(id: string) {
  downloadFile(await localTakes.exportFile(id))
}
async function discardThenSignOut() {
  for (const t of unsynced.value ?? []) await localTakes.remove(t.clientTakeId)
  await finishSignOut()
}

async function save() {
  if (!loaded.value) return // never overwrite a profile we couldn't read
  if (!Number.isInteger(form.gre_new_per_day) || form.gre_new_per_day < 0 || form.gre_new_per_day > RULES.GRE_NEW_PER_DAY_MAX) {
    status.value = 'error'
    return
  }
  status.value = 'saving'
  try {
    await profileStore.save({ ...form })
    status.value = 'saved'
  } catch {
    status.value = 'error'
  }
}
</script>

<template>
  <section>
    <h1>{{ t('settings') }}</h1>
    <div v-if="loadFailed" class="card stack" role="alert">
      <p class="error">Couldn't load your settings.</p>
      <button @click="load">Retry</button>
    </div>
    <form v-else class="stack" @submit.prevent="save">
      <label>每天新词数（0–30，明天生效）
        <input v-model.number="form.gre_new_per_day" type="number" min="0" :max="RULES.GRE_NEW_PER_DAY_MAX" step="1" data-new-per-day />
      </label>
      <label>{{ t('timezone') }}
        <select v-model="form.timezone"><option v-for="z in zones" :key="z" :value="z">{{ z }}</option></select>
      </label>
      <label>{{ t('uiLang') }}
        <select v-model="form.ui_lang"><option value="en">English</option><option value="zh">中文</option></select>
      </label>
      <label>{{ t('feedbackLang') }}
        <select v-model="form.feedback_lang"><option value="zh">中文</option><option value="en">English</option></select>
      </label>
      <label class="check"><input v-model="form.use_memory" type="checkbox" data-use-memory /> 出题和答后指导参考“我的记忆”</label>
      <p class="muted small">关掉后照常保存和整理记忆，只是不再用来出题和指导，方便你对比。评分从来不读记忆。</p>
      <label>{{ t('resume') }}<textarea v-model="form.resume_text" rows="8" /></label>
      <label>{{ t('background') }}<textarea v-model="form.background" rows="4" /></label>
      <label>{{ t('targetRoles') }}<input v-model="form.target_roles" /></label>
      <p class="muted">简历和背景只存在你的账号里，用来出题。</p>
      <button class="primary" :disabled="!loaded || status === 'saving'">{{ t('save') }}</button>
      <p v-if="status === 'saved'" role="status">{{ t('saved') }}</p>
      <p v-if="status === 'error'" class="error" role="alert">Save failed — try again.</p>
    </form>
    <button class="link sign-out" @click="signOut">{{ t('signOut') }}</button>
    <div v-if="unsynced" class="card stack" data-unsynced role="dialog">
      <p>还有 {{ unsynced.length }} 段录音没上传。退出后这台设备上的录音不会再上传。</p>
      <button class="sync primary" @click="syncThenSignOut">先同步</button>
      <button v-for="(t, i) in unsynced" :key="t.clientTakeId" class="export" @click="exportOne(t.clientTakeId)">导出第 {{ i + 1 }} 段</button>
      <button class="discard" @click="discardThenSignOut">删除后退出</button>
      <button class="cancel" @click="unsynced = null">取消</button>
    </div>
  </section>
</template>
