<script setup lang="ts">
export type IconName = 'home' | 'mic' | 'book' | 'chart' | 'user' | 'check' | 'flame' | 'sound' | 'bulb'
// Drawn at 24×24 with one stroke weight. The flame is the only filled icon.
const PATHS: Record<IconName, string[]> = {
  home: ['M4 11l8-7 8 7v8a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z', 'M10 20v-6h4v6'],
  mic: ['M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0z', 'M5 11a7 7 0 0 0 14 0M12 18v3'],
  book: ['M12 6c-2-1.5-5-2-8-2v15c3 0 6 .5 8 2 2-1.5 5-2 8-2V4c-3 0-6 .5-8 2zM12 6v15'],
  chart: ['M4 20V10M10 20V4M16 20v-7M21 20H3'],
  user: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4.500 20a7.500 7.500 0 0 1 15 0'],
  check: ['M5 13l4.500 4.500L19 7'],
  flame: ['M12.500 2c.6 3.400-1 5-2.400 6.800C8.900 7.900 8.700 6.800 8.700 5.700 6.200 7.600 4.500 10.500 4.500 13.700 4.500 18.300 7.900 22 12 22s7.500-3.500 7.500-8c0-5.300-3.800-8.500-7-12z'],
  sound: ['M4 10v4h4l5 4V6L8 10z', 'M16.500 9a4 4 0 0 1 0 6M19 6.500a8 8 0 0 1 0 11'],
  bulb: ['M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.500c.8.8 1 1.500 1 2.500h6c0-1 .2-1.700 1-2.500A6 6 0 0 0 12 3z'],
}
withDefaults(defineProps<{ name: IconName; size?: number }>(), { size: 22 })
</script>

<template>
  <svg :width="size" :height="size" viewBox="0 0 24 24" aria-hidden="true" :fill="name === 'flame' ? 'currentColor' : 'none'" :stroke="name === 'flame' ? 'none' : 'currentColor'" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path v-for="d in PATHS[name]" :key="d" :d="d" />
  </svg>
</template>
