import { test, expect } from '@playwright/test';
import { mkdir, writeFile, access, readFile, copyFile, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { launchNativeEditor } from './native-electron';
test.use({ trace: 'off' });
test.skip(
  process.env.M2_NATIVE_IME !== '1',
  'Requires an observed real Windows Microsoft Pinyin session and packaged executable.',
);
test('observe real Windows Pinyin without injecting text or editing APIs', async () => {
  test.setTimeout(7200000);
  const name = process.env.M2_NATIVE_EVIDENCE;
  if (!name || !/^[a-zA-Z0-9-]+$/.test(name)) throw Error('Unique M2 evidence name required');
  const output = resolve('../M2', name);
  await mkdir(output);
  const editor = await launchNativeEditor(),
    { app, page, directory } = editor;
  try {
    const fixture =
      '# IME\n\n**IME** \n\n> 引用\n\n- 列表\n\n尾\n\n' +
      '| A | B |\n| - | - |\n| ==表格== | `code` |\n\n' +
      '## M2 语法\n\nA <u>下划线</u> :smile: $x^2$ ![本地图形](assets/seed.svg)\n\n' +
      '- [ ] 任务\n\n> [!NOTE]\n> 输入期间不重建预览。\n\n' +
      '[TOC]\n\n脚注[^n]\n\n[^n]: 保留定义。\n\n' +
      '```mermaid\nflowchart LR\nA-->B\n```\n\n' +
      Array.from({ length: 300 }, (_, index) => `滚动对照 ${index} · 保持原文与组合位置。`).join(
        '\n\n',
      );
    const fixturePath = join(directory, 'fixture.md'),
      savePath = join(output, 'saved.md');
    await writeFile(fixturePath, fixture);
    await mkdir(join(directory, 'assets'));
    await copyFile(resolve('tests/fixtures/assets/seed.svg'), join(directory, 'assets/seed.svg'));
    // Prepare the known fixture asset beside both test files. This does not exercise M6 automatic asset copying.
    await mkdir(join(output, 'assets'));
    await copyFile(resolve('tests/fixtures/assets/seed.svg'), join(output, 'assets/seed.svg'));
    await app.evaluate(
      ({ dialog }, { fixturePath, savePath }) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [process.getBuiltinModule('fs').existsSync(savePath) ? savePath : fixturePath],
        });
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: savePath });
      },
      { fixturePath, savePath },
    );
    const runtime = await app.evaluate(({ app, BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0]!.webContents;
      // Same read-only runtime inspection used by M0; never infer preferences.
      const inspectable = contents as typeof contents & {
        getLastWebPreferences?: () => import('electron').WebPreferences;
      };
      if (!inspectable.getLastWebPreferences)
        throw new Error('Runtime web-preference inspection is unavailable');
      return {
        packaged: app.isPackaged,
        version: app.getVersion(),
        executable: process.execPath,
        versions: process.versions,
        preferences: inspectable.getLastWebPreferences(),
      };
    });
    expect(runtime.packaged).toBe(true);
    expect(runtime.preferences.contextIsolation).toBe(true);
    expect(runtime.preferences.sandbox).toBe(true);
    expect(runtime.preferences.nodeIntegration).toBe(false);
    const executableSha256 = createHash('sha256')
      .update(await readFile(runtime.executable))
      .digest('hex');
    await writeFile(
      join(output, 'runtime.json'),
      JSON.stringify(
        {
          ...runtime,
          executableSha256,
          fixture,
          fixtureSha256: createHash('sha256').update(fixture).digest('hex'),
          launcher: editor.launchMetadata,
          nativeInputInjectedByHarness: false,
        },
        null,
        2,
      ),
    );
    const errors: string[] = [],
      persistenceRetries: unknown[] = [];
    let snapshot = 0;
    const persist = async (state: unknown) => {
      const temporary = join(output, `events-${snapshot++}.pending`);
      await writeFile(
        temporary,
        JSON.stringify(
          {
            observedAt: new Date().toISOString(),
            errors,
            persistenceRetries,
            ...(state as object),
          },
          null,
          2,
        ),
      );
      for (let attempt = 0; ; attempt++) {
        try {
          await rename(temporary, join(output, 'events.json'));
          break;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (!['EBUSY', 'EPERM', 'EACCES'].includes(code ?? '') || attempt >= 20) throw error;
          persistenceRetries.push({ attempt, code, time: new Date().toISOString() });
          await new Promise((done) => setTimeout(done, 50));
        }
      }
    };
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.evaluate(() => {
      const global = globalThis as typeof globalThis & { __m2NativeEvents: unknown[] };
      global.__m2NativeEvents = [];
      const content = document.querySelector('.cm-content')!;
      for (const type of [
        'keydown',
        'compositionstart',
        'compositionupdate',
        'compositionend',
        'beforeinput',
        'input',
        'wheel',
      ])
        content.addEventListener(
          type,
          (event) => {
            const input = event as InputEvent & KeyboardEvent & CompositionEvent & WheelEvent,
              selection = document.getSelection();
            global.__m2NativeEvents.push({
              type: event.type,
              target: 'contentDOM',
              time: performance.now(),
              trusted: event.isTrusted,
              data: input.data ?? null,
              inputType: input.inputType ?? null,
              key: input.key ?? null,
              isComposing: input.isComposing ?? null,
              deltaY: input.deltaY ?? null,
              anchorOffset: selection?.anchorOffset,
              focusOffset: selection?.focusOffset,
              anchorText: selection?.anchorNode?.textContent,
            });
          },
          true,
        );
    });
    const report = async () => {
      const state = await page.locator('.cm-content').evaluate((element) => {
        const global = globalThis as typeof globalThis & { __m2NativeEvents: unknown[] };
        const content = element as HTMLElement & {
          cmTile?: {
            root?: {
              view?: {
                state: {
                  doc: { toString(): string };
                  selection: { ranges: Array<{ anchor: number; head: number }> };
                };
                composing: boolean;
                compositionStarted: boolean;
              };
            };
          };
        };
        const view = content.cmTile?.root?.view;
        const context = (
          content as HTMLElement & {
            editContext?: EventTarget & {
              text: string;
              selectionStart: number;
              selectionEnd: number;
            };
          }
        ).editContext;
        const contexts = global as typeof global & { __m2ObservedContexts?: WeakSet<object> };
        contexts.__m2ObservedContexts ??= new WeakSet();
        if (context && !contexts.__m2ObservedContexts.has(context)) {
          contexts.__m2ObservedContexts.add(context);
          for (const type of [
            'compositionstart',
            'compositionend',
            'textupdate',
            'textformatupdate',
            'characterboundsupdate',
          ])
            context.addEventListener(type, (event: Event) => {
              const update = event as Event &
                Partial<{
                  text: string;
                  data: string;
                  updateRangeStart: number;
                  updateRangeEnd: number;
                  selectionStart: number;
                  selectionEnd: number;
                  rangeStart: number;
                  rangeEnd: number;
                }>;
              global.__m2NativeEvents.push({
                type,
                target: 'EditContext',
                time: performance.now(),
                trusted: event.isTrusted,
                data: update.text ?? update.data ?? null,
                updateRangeStart: update.updateRangeStart,
                updateRangeEnd: update.updateRangeEnd,
                selectionStart: update.selectionStart,
                selectionEnd: update.selectionEnd,
                rangeStart: update.rangeStart,
                rangeEnd: update.rangeEnd,
              });
            });
        }
        return {
          events: global.__m2NativeEvents,
          source: view?.state.doc.toString(),
          ranges: view?.state.selection.ranges.map(({ anchor, head }) => ({ anchor, head })),
          composing: view?.composing,
          compositionStarted: view?.compositionStarted,
          nativeEditContext: context
            ? {
                text: context.text,
                selectionStart: context.selectionStart,
                selectionEnd: context.selectionEnd,
              }
            : null,
          mode: document.querySelector('.workspace')?.getAttribute('data-mode'),
          scrollTop: document.querySelector('.cm-scroller')?.scrollTop,
        };
      });
      await persist(state);
    };
    await writeFile(
      join(output, 'session.json'),
      JSON.stringify({
        ready: true,
        directory,
        output,
        fixturePath,
        savePath,
        executable: runtime.executable,
        electron: runtime.versions.electron,
      }),
    );
    console.log(
      JSON.stringify({ ready: true, directory, output, electron: runtime.versions.electron }),
    );
    for (;;) {
      await report();
      try {
        await access(join(directory, 'finish'));
        break;
      } catch {
        await new Promise((done) => setTimeout(done, 500));
      }
    }
    await report();
    await page.screenshot({ path: join(output, 'final-editor.png') });
    expect(errors).toEqual([]);
  } finally {
    await editor.close();
  }
});
