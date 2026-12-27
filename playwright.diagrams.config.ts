import { defineConfig } from '@playwright/test';

/** Run alone after functional tests so unrelated work does not contaminate latency. */
export default defineConfig({
  testDir: './tests/performance',
  testMatch: 'm2-diagrams.spec.ts',
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  outputDir: '../M2/diagram-standard-50-100-final/test-results',
  reporter: [['list'], ['json', { outputFile: '../M2/diagram-standard-50-100-final/report.json' }]],
});
