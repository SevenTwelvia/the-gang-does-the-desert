import { defineConfig } from '@playwright/test';

// End-to-end tests in Chromium, whose virtual authenticator stands in for a phone's passkeys.
export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/support/build.ts',
  // Each test file starts its own server on its own data, so files run side by side while the
  // steps inside a file run in order.
  fullyParallel: false,
  workers: 2,
  forbidOnly: !!process.env.CI,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    browserName: 'chromium',
    trace: 'off',
  },
});
