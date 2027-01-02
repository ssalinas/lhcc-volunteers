import { defineConfig, devices } from '@playwright/test';
import { BASE_URL } from './env.mjs';

export default defineConfig({
  testDir: '.',
  outputDir: '../test-results',
  // One server and database are shared, so run in order.
  workers: 1,
  globalSetup: './global-setup.mjs',
  reporter: [['list'], ['html', { open: 'never', outputFolder: '../playwright-report' }]],
  use: { baseURL: BASE_URL, timezoneId: 'America/New_York', trace: 'off' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'phone', use: { ...devices['Pixel 7'] } },
  ],
});
