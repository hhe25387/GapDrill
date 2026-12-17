import { createRouter, createWebHistory, type RouterHistory } from 'vue-router'
import { useSession } from '@/stores/session'

export function createAppRouter(history: RouterHistory = createWebHistory()) {
  const router = createRouter({
    history,
    routes: [
      { path: '/login', component: () => import('@/views/LoginView.vue'), meta: { public: true } },
      {
        path: '/',
        component: () => import('@/components/AppLayout.vue'),
        children: [
          { path: '', component: () => import('@/views/TodayView.vue') },
          { path: 'gre', component: () => import('@/views/GreView.vue') },
          { path: 'interview', component: () => import('@/views/InterviewView.vue') },
          { path: 'progress', component: () => import('@/views/ProgressView.vue') },
          { path: 'memory', component: () => import('@/views/MemoryView.vue') },
          { path: 'settings', component: () => import('@/views/SettingsView.vue') },
        ],
      },
      { path: '/:pathMatch(.*)*', redirect: '/' },
    ],
  })
  router.beforeEach(async (to) => {
    const session = useSession()
    if (!session.ready) await session.init()
    const signedIn = session.status === 'signedIn' || (session.status === 'offline' && !!session.user)
    if (!to.meta.public && !signedIn) return '/login'
    if (to.path === '/login' && signedIn) return '/'
  })
  return router
}
