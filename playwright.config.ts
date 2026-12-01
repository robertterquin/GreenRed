import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  use: {
    baseURL: 'http://localhost:4188',
    timezoneId: 'Asia/Manila',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', channel: process.env.PW_CHANNEL } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: {
    command: 'npm run build && npm run preview -- --host localhost --port 4188 --strictPort',
    url: 'http://localhost:4188',
    env: { GREENRED_QA: '1', VITE_SUPABASE_URL: 'https://greenred-qa.invalid', VITE_SUPABASE_PUBLISHABLE_KEY: 'qa-only-not-a-real-key' },
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
