import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config.ts'

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      globals: true,
      projects: [
        {
          extends: true,
          test: {
            name: 'unit',
            environment: 'jsdom',
            include: ['tests/unit/**/*.test.ts'],
            env: { VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_ANON_KEY: 'unit-test' },
          },
        },
        {
          extends: true,
          test: {
            name: 'int',
            environment: 'node',
            include: ['tests/int/**/*.test.ts'],
            fileParallelism: false,
            testTimeout: 20000,
          },
        },
      ],
    },
  }),
)
