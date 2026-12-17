import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/e2e',
  globalSetup: './tests/e2e/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  use: { baseURL: 'http://localhost:5199', trace: 'retain-on-failure' },
  projects: [{
    name: 'mobile',
    use: {
      ...devices['Pixel 7'],
      // A fake microphone (Chromium's beep) and no permission prompt.
      launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
      permissions: ['microphone'],
    },
  }],
  webServer: { command: 'npx vite --port 5199 --strictPort', url: 'http://localhost:5199', reuseExistingServer: false, env: { LLM_PROVIDER: 'fake', TRANSCRIBER: 'fake', FAKE_FAIL_ADVICE_EMAIL_PREFIX: 'e2e-advicefail-' } },
})
