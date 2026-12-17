import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'
import { fileURLToPath, URL } from 'node:url'
import { vercelApi } from './dev/apiPlugin.ts'

export default defineConfig({
  plugins: [
    vue(),
    vercelApi(),
    VitePWA({
      registerType: 'autoUpdate',
      // App shell only; data is never cached by the service worker in Plan 1.
      workbox: { globPatterns: ['**/*.{js,css,html,png,svg}'], navigateFallbackDenylist: [/^\/api\//] },
      manifest: {
        name: 'GapDrill',
        short_name: 'GapDrill',
        display: 'standalone',
        start_url: '/',
        theme_color: '#2f6f5e',
        background_color: '#f7f7f5',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
})
