<script setup lang="ts">
import { computed, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useMediaQuery } from '@/composables/useMediaQuery'
import { useSession } from '@/stores/session'
import AppIcon, { type IconName } from '@/components/AppIcon.vue'
import { t } from '@/i18n'

const wide = useMediaQuery('(min-width: 768px)')
const session = useSession()
const router = useRouter()
watch(() => session.status, (s) => { if (s === 'signedOut') router.replace('/login') })
const links = computed<{ to: string; label: string; icon: IconName; tone: string }[]>(() => [
  { to: '/', label: t('today'), icon: 'home', tone: 'mint' },
  { to: '/interview', label: t('interview'), icon: 'mic', tone: 'mint' },
  { to: '/gre', label: t('gre'), icon: 'book', tone: 'sun' },
  { to: '/progress', label: t('progress'), icon: 'chart', tone: 'lilac' },
])
</script>

<template>
  <div class="layout" :class="{ wide }">
    <nav :class="wide ? 'sidebar' : 'tabbar'">
      <RouterLink v-for="l in links" :key="l.to" :to="l.to" :class="`tone-${l.tone}`">
        <i><AppIcon :name="l.icon" :size="21" /></i>{{ l.label }}
      </RouterLink>
    </nav>
    <main>
      <p v-if="session.status === 'offline'" class="banner">{{ t('offline') }}</p>
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
.layout { min-height: 100dvh; }
main { padding: 16px 16px 96px; max-width: 720px; margin: 0 auto; }
.tabbar {
  position: fixed; inset: auto 0 0 0; display: grid; grid-template-columns: repeat(4, 1fr); z-index: 5;
  background: var(--surface); border-top: 1px solid var(--border);
  padding: 8px 8px calc(8px + env(safe-area-inset-bottom));
}
.tabbar a { display: grid; justify-items: center; gap: 1px; font-size: 0.72rem; }
.wide { display: grid; grid-template-columns: 200px 1fr; }
.wide main { padding-bottom: 24px; }
.sidebar { display: flex; flex-direction: column; gap: 4px; padding: 24px 12px; border-right: 1px solid var(--border); }
.sidebar a { display: flex; align-items: center; gap: 10px; padding: 6px 8px; }
nav a { color: var(--muted); text-decoration: none; border-radius: 12px; }
nav i { display: grid; place-items: center; width: 46px; height: 28px; border-radius: 99px; transition: transform 0.28s var(--spring), background 0.2s; }
nav a.router-link-exact-active { color: var(--text); font-weight: 700; }
nav a.router-link-exact-active i { color: var(--on-color); transform: scale(1.06); }
.tone-mint.router-link-exact-active i { background: var(--mint); }
.tone-sun.router-link-exact-active i { background: var(--sun); }
.tone-lilac.router-link-exact-active i { background: var(--lilac); }
.banner { background: var(--warn-soft); color: var(--text); padding: 8px 12px; border-radius: 8px; }
</style>
