import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [['list'], ['html', { outputFolder: '../M2/playwright-report', open: 'never' }]],
  outputDir: '../M2/test-results',
  use: { trace: 'retain-on-failure' },
});
