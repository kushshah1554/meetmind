import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  // One journey through the whole pipeline: the first run builds, and whisper needs a moment.
  timeout: 240_000,
  expect: { timeout: 10_000 },
  retries: 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:3100',
    // Where a failure is read from: a CI run cannot be watched.
    trace: 'retain-on-failure',
    // Your own Chrome locally; CI installs Chromium.
    channel: process.env.CI ? undefined : 'chrome',
  },
  webServer: {
    // Starts everything the app needs on its own ports, and only answers once all is ready.
    command: 'node stack.mjs',
    url: 'http://127.0.0.1:3100/login',
    timeout: 420_000,
    reuseExistingServer: false,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
