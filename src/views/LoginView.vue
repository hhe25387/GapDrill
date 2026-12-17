<script setup lang="ts">
import { ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useSession } from '@/stores/session'
import { t } from '@/i18n'

const session = useSession()
const router = useRouter()
const email = ref('')
const password = ref('')
const mode = ref<'signIn' | 'signUp'>('signIn')
const error = ref('')
const busy = ref(false)
const info = ref('')

// Back online after an offline launch: auto-refresh signs the user in again.
watch(() => session.status, (s) => { if (s === 'signedIn') router.replace('/') })

async function submit() {
  error.value = ''
  busy.value = true
  try {
    if (mode.value === 'signIn') await session.signIn(email.value, password.value)
    else if (!(await session.signUp(email.value, password.value))) info.value = 'Check your email to confirm the account, then sign in.'
    if (session.status === 'signedIn') router.replace('/')
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="login">
    <h1>GapDrill</h1>
    <form @submit.prevent="submit">
      <label>{{ t('email') }}<input v-model="email" type="email" autocomplete="email" required /></label>
      <label>{{ t('password') }}<input v-model="password" type="password" autocomplete="current-password" minlength="6" required /></label>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-if="info" role="status">{{ info }}</p>
      <button class="primary" :disabled="busy">{{ mode === 'signIn' ? t('signIn') : t('signUp') }}</button>
      <button type="button" class="link" @click="mode = mode === 'signIn' ? 'signUp' : 'signIn'">
        {{ mode === 'signIn' ? t('signUp') : t('signIn') }}
      </button>
    </form>
  </main>
</template>

<style scoped>
.login { max-width: 360px; margin: 15vh auto 0; padding: 0 16px; }
form { display: flex; flex-direction: column; gap: 12px; }
</style>
