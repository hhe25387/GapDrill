import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { createAppRouter } from './router'
import './style.css'

// Ask the browser not to evict local recordings under storage pressure (spec §11.2).
void navigator.storage?.persist?.().catch(() => {})

createApp(App).use(createPinia()).use(createAppRouter()).mount('#app')
