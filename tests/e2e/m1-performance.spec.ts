import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cpus, arch, platform, release, totalmem } from 'node:os';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { EditorView } from '@codemirror/view';
import {
  correlateInputTrace,
  distribution,
  type InputSample,
  type JsSpan,
} from '../performance/trace-analysis';
import { setDialogs, shortcut, type RunningEditor } from './electron-helpers';
import { launchNativeEditor } from './native-electron';
import { readNativeTrace } from '../performance/native-trace';

test.describe.configure({ timeout: 300_000 });
// Keep native Chromium tracing; exclude the runner's extra DOM snapshot work.
test.use({ trace: 'off' });
test.skip(process.env.M1_PERF !== '1', 'Fixed-machine release trace: set M1_PERF=1.');

interface Scenario {
  name: string;
  text: string;
  openingFence: boolean;
}

interface CapturedSample extends InputSample {
  events: Array<{
    type: string;
    key?: string;
    trusted: boolean;
    inputType?: string;
    data?: string | null;
  }>;
}

interface Instrumentation {
  currentId: string | null;
  samples: Record<string, CapturedSample>;
  longTasks: Array<{ start: number; duration: number }>;
  observer: PerformanceObserver;
  restore(): void;
}

type InstrumentedGlobal = typeof globalThis & { __m1Performance?: Instrumentation };
type CmElement = HTMLElement & { cmTile?: { root?: { view?: EditorView } } };

function fixture(prefix: string, repeated: string, suffix = '\n\nend'): string {
  const needed = 100_000 - prefix.length - suffix.length;
  return prefix + repeated.repeat(Math.ceil(needed / repeated.length)).slice(0, needed) + suffix;
}

function scenarios(): Scenario[] {
  return [
    {
      name: 'table-side',
      text: fixture(
        'bench seed\n\n| A | B |\n| --- | --- |\n| cell | value |\n\n',
        'plain **bold** paragraph.\n\n',
      ),
      openingFence: false,
    },
    {
      name: 'ordinary-fence-boundary',
      text: fixture('```js\n', 'const value = "# **literal**";\n', '\n```\n\nend'),
      openingFence: true,
    },
    {
      name: 'long-list',
      text: fixture('- bench seed\n', '- list **bold** item\n  - nested item\n'),
      openingFence: false,
    },
    {
      name: 'single-paragraph',
      text: fixture('bench seed ', 'plain text content ', ''),
      openingFence: false,
    },
  ];
}

async function installInstrumentation(page: Page): Promise<void> {
  await page.evaluate(() => {
    const target = globalThis as InstrumentedGlobal;
    target.__m1Performance?.restore();
    const content = document.querySelector('.cm-content') as CmElement | null;
    const existingView = content?.cmTile?.root?.view;
    const constructor = existingView?.constructor as typeof EditorView | undefined;
    const view = content && constructor?.findFromDOM(content);
    if (!view || view !== existingView)
      throw new Error(
        'Pinned CM DOM bootstrap/public findFromDOM unavailable; no production hook fallback',
      );
    const nativeContext = (view.contentDOM as HTMLElement & { editContext?: EventTarget })
      .editContext;
    const statePrototype = Object.getPrototypeOf(view.state) as {
      update: typeof view.state.update;
    };
    const originalStateUpdate = statePrototype.update;
    const originalDispatch = view.dispatch;
    const observer = new PerformanceObserver((list) => {
      target.__m1Performance?.longTasks.push(
        ...list.getEntries().map((entry) => ({ start: entry.startTime, duration: entry.duration })),
      );
    });
    observer.observe({ entryTypes: ['longtask'] });
    const capture: Instrumentation = {
      currentId: null,
      samples: {},
      longTasks: [],
      observer,
      restore() {
        observer.disconnect();
        statePrototype.update = originalStateUpdate;
        view.dispatch = originalDispatch;
        view.contentDOM.removeEventListener('keydown', onKeydown, true);
        view.contentDOM.removeEventListener('input', onInput, true);
        nativeContext?.removeEventListener('textupdate', onInput);
        window.removeEventListener('blur', onBlur);
        document.removeEventListener('visibilitychange', onVisibility);
        delete target.__m1Performance;
      },
    };
    target.__m1Performance = capture;
    const sample = () => (capture.currentId ? capture.samples[capture.currentId] : undefined);
    const span = (entry: CapturedSample | undefined, phase: JsSpan['phase'], from: number) => {
      if (!entry) return;
      const to = performance.now();
      entry.jsSpans.push({ phase, from, to });
      performance.measure(`m1.js:${entry.id}:${phase}:${entry.jsSpans.length}`, {
        start: from,
        end: to,
      });
    };
    statePrototype.update = function (...specs) {
      const entry = sample();
      const from = performance.now();
      try {
        return Reflect.apply(originalStateUpdate, this, specs) as ReturnType<
          typeof originalStateUpdate
        >;
      } finally {
        span(entry, 'state.update', from);
      }
    };
    view.dispatch = function (...specs) {
      const entry = sample();
      // EditorView.dispatch is bound in CM and commands destructure it. Preserve
      // that API: a test wrapper must work without a JavaScript receiver too.
      const before = view.state;
      const from = performance.now();
      try {
        Reflect.apply(originalDispatch, view, specs);
      } finally {
        span(entry, 'view.dispatch', from);
        if (entry && (before.doc !== view.state.doc || !before.selection.eq(view.state.selection)))
          performance.mark(`m1.state:${entry.id}`);
      }
    };
    // Exercise CM's documented bound dispatch contract before fixed samples.
    // This no-op catches instrumentation that only works as view.dispatch(...).
    const detachedDispatch = view.dispatch;
    detachedDispatch({});
    function onKeydown(event: KeyboardEvent) {
      const entry = sample();
      if (!entry) return;
      entry.events.push({ type: 'keydown', key: event.key, trusted: event.isTrusted });
      if (event.isTrusted) entry.trustedKeydowns += 1;
      performance.mark(`m1.keydown:${entry.id}`);
    }
    function onInput(event: Event) {
      const entry = sample();
      if (!entry) return;
      const input = event as InputEvent & { text?: string };
      entry.events.push({
        type: event.type,
        trusted: input.isTrusted,
        inputType: input.inputType,
        data: input.data ?? input.text ?? null,
      });
    }
    function onBlur() {
      const entry = sample();
      if (entry?.focus) entry.focus.lostDuringSample = true;
    }
    function onVisibility() {
      if (document.visibilityState !== 'visible') onBlur();
    }
    view.contentDOM.addEventListener('keydown', onKeydown, true);
    view.contentDOM.addEventListener('input', onInput, true);
    nativeContext?.addEventListener('textupdate', onInput);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
  });
}

async function inputSample(
  page: Page,
  scenario: Scenario,
  id: string,
  key: string,
  operation: InputSample['operation'],
): Promise<CapturedSample> {
  await page.evaluate(
    ({ id, scenario, key, operation }) => {
      const capture = (globalThis as InstrumentedGlobal).__m1Performance;
      const content = document.querySelector('.cm-content') as CmElement | null;
      const view = content?.cmTile?.root?.view;
      if (!capture || !view) throw new Error('Missing performance instrumentation');
      const state = view.state;
      const before = {
        length: state.doc.length,
        anchor: state.selection.main.anchor,
        head: state.selection.main.head,
        contextFrom: Math.max(0, state.selection.main.head - 8),
        context: state.doc.sliceString(
          Math.max(0, state.selection.main.head - 8),
          Math.min(state.doc.length, state.selection.main.head + 8),
        ),
      };
      capture.currentId = id;
      capture.samples[id] = {
        id,
        scenario,
        operation,
        key,
        before,
        after: before,
        changed: false,
        trustedKeydowns: 0,
        jsSpans: [],
        events: [],
        focus: {
          atDispatch: document.hasFocus(),
          atSettled: false,
          visibleAtDispatch: document.visibilityState === 'visible',
          visibleAtSettled: false,
        },
      };
      performance.mark(`m1.dispatch:${id}`);
    },
    { id, scenario: scenario.name, key, operation },
  );
  // Playwright's trusted CDP key path bypasses the system IME. This benchmark
  // measures keyboard input; the real Microsoft Pinyin gate is separate.
  await page.keyboard.press(key);
  // Isolation pacing only. This delay is never a latency endpoint or a success signal.
  await page.waitForTimeout(65);
  return page.evaluate((id) => {
    const capture = (globalThis as InstrumentedGlobal).__m1Performance;
    const content = document.querySelector('.cm-content') as CmElement | null;
    const view = content?.cmTile?.root?.view;
    const sample = capture?.samples[id];
    if (!capture || !sample || !view) throw new Error('Missing performance sample');
    const state = view.state;
    sample.after = {
      length: state.doc.length,
      anchor: state.selection.main.anchor,
      head: state.selection.main.head,
      contextFrom: sample.before.contextFrom,
      context: state.doc.sliceString(
        sample.before.contextFrom!,
        sample.before.contextFrom! +
          sample.before.context!.length +
          (sample.operation === 'insert'
            ? sample.key.length
            : sample.operation === 'delete'
              ? -1
              : 0),
      ),
    };
    sample.changed =
      sample.before.length !== sample.after.length ||
      sample.before.anchor !== sample.after.anchor ||
      sample.before.head !== sample.after.head;
    if (sample.focus) {
      sample.focus.atSettled = document.hasFocus();
      sample.focus.visibleAtSettled = document.visibilityState === 'visible';
    }
    performance.mark(`m1.settled:${id}`);
    capture.currentId = null;
    return sample;
  }, id);
}

async function prepare(editor: RunningEditor, scenario: Scenario): Promise<void> {
  const path = join(editor.directory, `${scenario.name}.md`);
  await writeFile(path, scenario.text);
  await setDialogs(editor.app, { openPaths: [path] });
  await shortcut(editor.page, 'O');
  await expect(editor.page.getByRole('tab', { selected: true })).toContainText(
    `${scenario.name}.md`,
  );
  await expect(editor.page.locator('.workspace')).toHaveAttribute('data-mode', 'preview');
  await editor.page.locator('.cm-content').focus();
  await shortcut(editor.page, 'Home');
  // Keep setup independent of source/widget DOM text and avoid CM edit calls.
  const steps = scenario.openingFence ? 3 : 8;
  for (let index = 0; index < steps; index += 1) await editor.page.keyboard.press('ArrowRight');
  await editor.page.waitForTimeout(2000);
}

async function buildIdentity(executablePath: string, packaged: boolean) {
  const execute = promisify(execFile);
  const git = async (args: string[]) => (await execute('git', args)).stdout.trim();
  const buildRoot = resolve(process.env.MYEDITOR_BUILD_ROOT ?? 'out');
  const assets = await readdir(join(buildRoot, 'renderer/assets'));
  const paths = [
    resolve('package-lock.json'),
    resolve('tests/e2e/m1-performance.spec.ts'),
    resolve('tests/e2e/native-electron.ts'),
    resolve('tests/e2e/electron-helpers.ts'),
    resolve('tests/performance/trace-analysis.ts'),
    resolve('tests/performance/native-trace.ts'),
    resolve('docs/M1-performance-protocol.md'),
    join(buildRoot, 'main/index.js'),
    join(buildRoot, 'preload/index.js'),
    ...assets.map((name) => join(buildRoot, 'renderer/assets', name)),
  ];
  paths.push(executablePath);
  if (packaged) paths.push(join(dirname(executablePath), 'resources', 'app.asar'));
  return {
    commit: await git(['rev-parse', 'HEAD']),
    dirty: await git(['status', '--porcelain']),
    files: await Promise.all(
      paths.map(async (path) => ({
        path,
        sha256: createHash('sha256')
          .update(await readFile(path))
          .digest('hex'),
      })),
    ),
  };
}

async function diskEnvironment(): Promise<unknown> {
  if (platform() !== 'win32')
    return { status: 'not-recorded', reason: 'Windows reference machine protocol' };
  try {
    const { stdout } = await promisify(execFile)('powershell.exe', [
      '-NoProfile',
      '-Command',
      'Get-CimInstance Win32_DiskDrive | Select-Object Model,MediaType,Size | ConvertTo-Json -Compress',
    ]);
    return JSON.parse(stdout) as unknown;
  } catch (error) {
    return {
      status: 'unavailable',
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

// eslint-disable-next-line no-empty-pattern
test('1024 trusted inputs on four 100k release fixtures, native event-to-presentation trace', async ({}, testInfo) => {
  const editor = await launchNativeEditor();
  const rendererErrors: Array<{ type: 'pageerror' | 'console.error'; message: string }> = [];
  editor.page.on('pageerror', (error) => {
    rendererErrors.push({ type: 'pageerror', message: error.stack ?? error.message });
  });
  editor.page.on('console', (message) => {
    if (message.type() === 'error')
      rendererErrors.push({ type: 'console.error', message: message.text() });
  });
  const results: Array<
    ReturnType<typeof correlateInputTrace> & {
      scenario: string;
      sourceCorrect: boolean;
      sourceSha256: string;
      tracePath: string;
      traceConversion: Awaited<ReturnType<typeof readNativeTrace>>['conversion'];
      traceBufferUsage: unknown;
      longTasks: Array<{ start: number; duration: number }>;
    }
  > = [];
  let recording = false;
  try {
    await installInstrumentation(editor.page);
    const environment = await editor.app.evaluate(({ app, BrowserWindow, screen }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      const display = screen.getDisplayMatching(window.getBounds());
      return {
        versions: process.versions,
        executablePath: process.execPath,
        packaged: app.isPackaged,
        displays: screen.getAllDisplays(),
        windowDisplay: display,
        windowFocused: window.isFocused(),
        windowVisible: window.isVisible(),
        windowMinimized: window.isMinimized(),
        gpuFeatures: app.getGPUFeatureStatus(),
        renderingSwitches: {
          enabledFeatures: app.commandLine.getSwitchValue('enable-features'),
          disabledFeatures: app.commandLine.getSwitchValue('disable-features'),
          disableGpuVsync: app.commandLine.hasSwitch('disable-gpu-vsync'),
          disableFrameRateLimit: app.commandLine.hasSwitch('disable-frame-rate-limit'),
          fakeVsyncRate: app.commandLine.getSwitchValue('fake-vsync-rate'),
          disableDirectComposition: app.commandLine.hasSwitch('disable-direct-composition'),
        },
      };
    });
    const identity = await buildIdentity(environment.executablePath, environment.packaged);
    const gpuInformation = await editor.app.evaluate(({ app }) => app.getGPUInfo('complete'));
    const disks = await diskEnvironment();
    const availableCategories = await editor.app.evaluate(({ contentTracing }) =>
      contentTracing.getCategories(),
    );
    const traceCategories = [
      'cc',
      'input',
      'benchmark',
      'latencyInfo',
      'blink.user_timing',
      'devtools.timeline',
    ];
    const pageEnvironment = await editor.page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      devicePixelRatio,
      visibilityState: document.visibilityState,
      documentFocused: document.hasFocus(),
    }));
    expect(pageEnvironment.visibilityState).toBe('visible');
    expect(pageEnvironment.documentFocused).toBe(true);
    expect(environment.windowFocused).toBe(true);
    expect(environment.windowVisible).toBe(true);
    expect(environment.windowMinimized).toBe(false);
    for (const scenario of scenarios()) {
      expect(scenario.text.length).toBe(100_000);
      await prepare(editor, scenario);
      const actions: Array<{ key: string; operation: InputSample['operation'] }> =
        scenario.openingFence
          ? [
              { key: 'Backspace', operation: 'delete' },
              { key: '`', operation: 'insert' },
              { key: 'ArrowLeft', operation: 'navigate' },
              { key: 'ArrowRight', operation: 'navigate' },
            ]
          : [
              { key: 'x', operation: 'insert' },
              { key: 'Backspace', operation: 'delete' },
              { key: 'ArrowLeft', operation: 'navigate' },
              { key: 'ArrowRight', operation: 'navigate' },
            ];
      for (let warmup = 0; warmup < 16; warmup += 1) {
        const action = actions[warmup % actions.length]!;
        await inputSample(
          editor.page,
          scenario,
          `warmup-${scenario.name}-${warmup}`,
          action.key,
          action.operation,
        );
      }
      await editor.page.evaluate(() => {
        const capture = (globalThis as InstrumentedGlobal).__m1Performance!;
        capture.samples = {};
        capture.longTasks = [];
        performance.clearMarks();
        performance.clearMeasures();
      });
      await editor.app.evaluate(
        ({ contentTracing }, included_categories) =>
          contentTracing.startRecording({
            included_categories,
            recording_mode: 'record-until-full',
            trace_buffer_size_in_kb: 256_000,
          }),
        traceCategories,
      );
      recording = true;
      const samples: CapturedSample[] = [];
      for (let index = 0; index < 256; index += 1) {
        const action = actions[index % actions.length]!;
        samples.push(
          await inputSample(
            editor.page,
            scenario,
            `${scenario.name}-${index}`,
            action.key,
            action.operation,
          ),
        );
      }
      await editor.page.waitForTimeout(100);
      const traceBufferUsage = await editor.app.evaluate(({ contentTracing }) =>
        contentTracing.getTraceBufferUsage(),
      );
      const protobuf = Number(environment.versions.electron?.split('.')[0]) >= 45;
      const tracePath = testInfo.outputPath(
        `${scenario.name}-native-trace.${protobuf ? 'pftrace' : 'json'}`,
      );
      await editor.app.evaluate(
        ({ contentTracing }, path) => contentTracing.stopRecording(path),
        tracePath,
      );
      recording = false;
      const capture = await editor.page.evaluate(() => {
        const content = document.querySelector('.cm-content') as CmElement;
        const view = content.cmTile?.root?.view;
        if (!view) throw new Error('Missing CM view after performance samples');
        return {
          source: view.state.doc.toString(),
          longTasks: (globalThis as InstrumentedGlobal).__m1Performance!.longTasks,
        };
      });
      const raw = await readNativeTrace(
        tracePath,
        testInfo.outputPath(`${scenario.name}-native-trace-export.json`),
      );
      const result = {
        ...correlateInputTrace(raw.traceEvents, samples),
        scenario: scenario.name,
        sourceCorrect: capture.source === scenario.text,
        sourceSha256: createHash('sha256').update(capture.source).digest('hex'),
        tracePath,
        traceConversion: raw.conversion,
        traceBufferUsage,
        longTasks: capture.longTasks,
      };
      results.push(result);
      await writeFile(
        testInfo.outputPath(`${scenario.name}-samples.json`),
        JSON.stringify(result, null, 2),
      );
      await editor.page.screenshot({ path: testInfo.outputPath(`${scenario.name}-editor.png`) });
    }
    const samples = results.flatMap((result) => result.samples);
    const report = {
      protocol: resolve('docs/M1-performance-protocol.md'),
      metric:
        'Chromium native key generation to corresponding presented-frame termination (EventLatency)',
      injection:
        'Playwright trusted CDP keyboard; system IME bypassed; actual Microsoft Pinyin assessed separately',
      build: identity,
      launcher: editor.launchMetadata,
      instrumentation: {
        chromiumNativeTrace: true,
        playwrightDomSnapshots: false,
        javascriptStateAndDispatchSpans: true,
      },
      environment: {
        ...environment,
        gpuInformation,
        page: pageEnvironment,
        availableCategories,
        traceCategories,
        os: platform(),
        architecture: arch(),
        osRelease: release(),
        cpu: cpus()[0]?.model,
        logicalCpus: cpus().length,
        totalMemoryBytes: totalmem(),
        cache:
          'Warm document/OS caches; 2s idle + 16 explicit warmup actions per fixture; no cache clearing',
        disk: disks,
      },
      targetMs: 16,
      expectedSamples: 1024,
      rendererErrors,
      eventLatency: distribution(samples.flatMap((sample) => sample.eventLatencyMs ?? [])),
      jsTransactionDispatch: distribution(samples.map((sample) => sample.jsTransactionDispatchMs)),
      operations: Object.fromEntries(
        ['insert', 'delete', 'navigate'].map((operation) => [
          operation,
          distribution(
            samples
              .filter((sample) => sample.operation === operation)
              .flatMap((sample) => sample.eventLatencyMs ?? []),
          ),
        ]),
      ),
      scenarios: results,
    };
    const reportPath = testInfo.outputPath('m1-release-input-report.json');
    await writeFile(reportPath, JSON.stringify(report, null, 2));
    await testInfo.attach('m1-release-input-report', {
      path: reportPath,
      contentType: 'application/json',
    });
    // Assertions happen after preserving every fixed sample and trace, including failures.
    expect(samples).toHaveLength(1024);
    expect(rendererErrors, 'renderer errors invalidate the fixed keyboard path').toEqual([]);
    for (const result of results) {
      expect(result.sourceCorrect, `${result.scenario}: source fidelity`).toBe(true);
      expect(
        result.unmatched.map(({ id, reasons }) => ({ id, reasons })),
        `${result.scenario}: all native frames must be verifiable`,
      ).toEqual([]);
      expect(result.eventLatency.count).toBe(256);
      expect(
        result.eventLatency.p95,
        `${result.scenario}: native event-to-presentation p95`,
      ).toBeLessThan(16);
    }
    expect(report.eventLatency.p95).toBeLessThan(16);
  } finally {
    if (recording)
      await editor.app
        .evaluate(({ contentTracing }) => contentTracing.stopRecording())
        .catch(() => undefined);
    await editor.page
      .evaluate(() => (globalThis as InstrumentedGlobal).__m1Performance?.restore())
      .catch(() => undefined);
    await editor.close();
  }
});
