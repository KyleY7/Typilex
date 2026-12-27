import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { cpus, arch, platform, release, totalmem } from 'node:os';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { oneMebibyteFixtures } from '../fixtures/m0-fixtures';
import { afterVisibleFrame, setDialogs, shortcut } from './electron-helpers';
import { launchNativeEditor as launchEditor } from './native-electron';

test.describe.configure({ timeout: 180_000 });
test.use({ trace: 'off' });
test.skip(process.env.M0_PERF !== '1', 'Opt-in fixed-machine smoke: set M0_PERF=1.');

function summary(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    samples,
    p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted.at(-1),
  };
}

// eslint-disable-next-line no-empty-pattern
test('10 process starts, isolated profiles, observed editable UI', async ({}, testInfo) => {
  const samples: number[] = [];
  let versions: Record<string, string | undefined> | undefined;
  let artifact: { executablePath: string | null; packaged: boolean } | undefined;
  for (let index = 0; index < 10; index += 1) {
    const editor = await launchEditor();
    try {
      await editor.page.locator('.cm-content').click();
      await editor.page.keyboard.insertText('startup-response');
      await expect(editor.page.locator('.cm-content')).toContainText('startup-response');
      await afterVisibleFrame(editor.page);
      samples.push(performance.now() - editor.launchStarted);
      versions = await editor.app.evaluate(() => process.versions);
      artifact = { executablePath: editor.executablePath, packaged: editor.packaged };
    } finally {
      await editor.close();
    }
  }
  const lock = await readFile('package-lock.json');
  const report = {
    metric: 'process launch to observed editable UI and two requestAnimationFrame callbacks',
    units: 'milliseconds',
    cache: 'new userData per process; OS filesystem caches NOT cleared',
    artifact: {
      entryPoint: artifact?.executablePath ?? resolve('out/main/index.js'),
      isPackaged: artifact?.packaged,
    },
    caveat:
      'Includes Playwright transport and assertion latency; rAF is not proof of compositor presentation.',
    environment: {
      platform: platform(),
      architecture: arch(),
      osRelease: release(),
      cpu: cpus()[0]?.model,
      logicalCpus: cpus().length,
      totalMemoryBytes: totalmem(),
      lockSha256: createHash('sha256').update(lock).digest('hex'),
      versions,
      display:
        'Refresh rate and Windows scaling require the accompanying native environment record.',
    },
    result: summary(samples),
    targetMs: 2000,
  };
  await writeFile(testInfo.outputPath('startup-samples.json'), JSON.stringify(report, null, 2));
  await testInfo.attach('startup-samples', {
    body: JSON.stringify(report, null, 2),
    contentType: 'application/json',
  });
  for (const sample of samples) expect(sample).toBeLessThan(2000);
});

// eslint-disable-next-line no-empty-pattern
test('1 MiB open to observed editable first screen, three text shapes', async ({}, testInfo) => {
  const editor = await launchEditor();
  const samples: Array<{
    name: string;
    bytes: number;
    observedMs: number;
    longTasks: number[];
    fileMeasurements: Array<{ duration: number; detail: unknown }>;
    cmMeasurements: Array<{ name: string; duration: number; detail: unknown }>;
  }> = [];
  try {
    for (const fixture of oneMebibyteFixtures()) {
      const path = join(editor.directory, fixture.name);
      await writeFile(path, fixture.text);
      await setDialogs(editor.app, { openPaths: [path] });
      await editor.page.evaluate(() => {
        const target = globalThis as typeof globalThis & {
          __m0LongTasks: number[];
          __m0LongTaskObserver: PerformanceObserver;
        };
        target.__m0LongTasks = [];
        target.__m0LongTaskObserver = new PerformanceObserver((list) => {
          target.__m0LongTasks.push(...list.getEntries().map((entry) => entry.duration));
        });
        target.__m0LongTaskObserver.observe({ entryTypes: ['longtask'] });
      });
      const start = performance.now();
      await shortcut(editor.page, 'O');
      await expect(editor.page.getByRole('tab', { selected: true })).toContainText(fixture.name);
      await expect(editor.page.locator('.cm-content')).toHaveAttribute('contenteditable', 'true');
      // CM renders separate line elements; their textContent has no synthetic newlines.
      const firstLineStart = fixture.text.split('\n', 1)[0]!.slice(0, 25);
      await expect(editor.page.locator('.cm-content .cm-line').first()).toContainText(
        firstLineStart,
      );
      await afterVisibleFrame(editor.page);
      const observedMs = performance.now() - start;
      const documentId = await editor.page
        .getByRole('tab', { selected: true })
        .getAttribute('data-document-id');
      const fileMeasurements = await editor.app.evaluate(() =>
        performance.getEntriesByName('myeditor.file.open').map((entry) => ({
          duration: entry.duration,
          detail: (entry as PerformanceMeasure).detail as unknown,
        })),
      );
      const cmMeasurements = await editor.page.evaluate(
        (identity) =>
          performance
            .getEntriesByType('measure')
            .filter((entry) => {
              const detail = (entry as PerformanceMeasure).detail as { documentId?: string };
              return entry.name.startsWith('myeditor:') && detail?.documentId === identity;
            })
            .map((entry) => ({
              name: entry.name,
              duration: entry.duration,
              detail: (entry as PerformanceMeasure).detail as unknown,
            })),
        documentId,
      );
      expect(fileMeasurements).toHaveLength(1);
      expect(fileMeasurements[0]?.detail).toMatchObject({ id: documentId, bytes: fixture.bytes });
      expect(cmMeasurements.some((entry) => entry.name.startsWith('myeditor:state.create:'))).toBe(
        true,
      );
      expect(
        cmMeasurements.some((entry) => /^myeditor:view\.(create|switch):/.test(entry.name)),
      ).toBe(true);
      const longTasks = await editor.page.evaluate(() => {
        const target = globalThis as typeof globalThis & {
          __m0LongTasks: number[];
          __m0LongTaskObserver: PerformanceObserver;
        };
        target.__m0LongTaskObserver.disconnect();
        return target.__m0LongTasks;
      });
      samples.push({
        name: fixture.name,
        bytes: fixture.bytes,
        observedMs,
        longTasks,
        fileMeasurements,
        cmMeasurements,
      });
      await editor.page.screenshot({ path: testInfo.outputPath(`${fixture.name}.png`) });
    }
    const report = {
      metric: 'Ctrl+O dispatch to active document, editable first-screen DOM, two rAF callbacks',
      units: 'milliseconds',
      cache: 'Fixture files just written; warm OS filesystem cache',
      artifact: { executablePath: editor.executablePath, isPackaged: editor.packaged },
      caveat:
        'Includes automation overhead; not compositor frame timing or full-document layout. fileMeasurements/CM measurements are actual bounded Performance API segments and do not measure frame presentation.',
      samples,
      targetMs: 1000,
    };
    await writeFile(testInfo.outputPath('open-1mib-samples.json'), JSON.stringify(report, null, 2));
    await testInfo.attach('open-1mib-samples', {
      body: JSON.stringify(report, null, 2),
      contentType: 'application/json',
    });
    for (const sample of samples) expect(sample.observedMs).toBeLessThan(1000);
  } finally {
    await editor.close();
  }
});
