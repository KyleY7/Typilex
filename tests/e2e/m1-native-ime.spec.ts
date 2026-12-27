import { test } from '@playwright/test';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { launchNativeEditor } from './native-electron';

// A live observation harness. All composing keys are sent by the native UI tool.
test.use({ trace: 'off' });
test.skip(process.env.M1_NATIVE_IME !== '1', 'Requires an observed Microsoft Pinyin session.');
test('observe native Microsoft Pinyin in the unmodified product runtime', async () => {
  test.setTimeout(7_200_000);
  const name = process.env.M1_NATIVE_EVIDENCE;
  if (!name || !/^[a-zA-Z0-9-]+$/.test(name)) throw new Error('Provide a unique evidence name');
  const output = resolve('../M1', name);
  await mkdir(output);
  const editor = await launchNativeEditor();
  const { app, page, directory } = editor;
  const fixture =
    '# IME\n\n**IME** \n\n> 引用\n\n- 列表\n\n尾\n\n' +
    Array.from({ length: 300 }, (_, index) => `滚动对照 ${index} · 保持原文与组合位置。`).join(
      '\n\n',
    );
  const fixturePath = join(directory, 'fixture.md');
  await writeFile(fixturePath, fixture);
  await app.evaluate(
    ({ dialog }, { fixturePath, savePath }) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: savePath });
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [process.getBuiltinModule('fs').existsSync(savePath) ? savePath : fixturePath],
      });
    },
    { fixturePath, savePath: join(output, 'saved.md') },
  );
  const runtime = await app.evaluate(({ app, BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]
      .webContents as import('electron').WebContents & {
      getLastWebPreferences?: () => import('electron').WebPreferences;
    };
    if (!contents.getLastWebPreferences) throw new Error('Runtime preference accessor unavailable');
    return {
      packaged: app.isPackaged,
      version: app.getVersion(),
      executable: process.execPath,
      versions: process.versions,
      security: contents.getLastWebPreferences(),
    };
  });
  const paths = ['out/main/index.js', 'out/preload/index.js'];
  for (const file of await readdir('out/renderer/assets'))
    paths.push(`out/renderer/assets/${file}`);
  const build = await Promise.all(
    paths.map(async (path) => ({
      path,
      sha256: createHash('sha256')
        .update(await readFile(path))
        .digest('hex'),
    })),
  );
  await writeFile(
    join(output, 'runtime.json'),
    JSON.stringify({ ...runtime, fixture, build, launcher: editor.launchMetadata }, null, 2),
  );
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
  });
  await page.evaluate(() => {
    const observed = globalThis as typeof globalThis & { __nativeImeEvents: unknown[] };
    observed.__nativeImeEvents = [];
    for (const type of [
      'keydown',
      'compositionstart',
      'compositionupdate',
      'compositionend',
      'beforeinput',
      'input',
    ]) {
      document.querySelector('.cm-content')!.addEventListener(
        type,
        (raw) => {
          const event = raw as InputEvent & KeyboardEvent & CompositionEvent;
          const selection = document.getSelection();
          observed.__nativeImeEvents.push({
            type: event.type,
            time: performance.now(),
            trusted: event.isTrusted,
            data: event.data ?? null,
            inputType: event.inputType ?? null,
            key: event.key ?? null,
            isComposing: event.isComposing ?? null,
            anchorOffset: selection?.anchorOffset,
            focusOffset: selection?.focusOffset,
            anchorText: selection?.anchorNode?.textContent,
          });
        },
        true,
      );
    }
  });
  const report = async () => {
    const data = await page.evaluate(() => {
      const observed = globalThis as typeof globalThis & { __nativeImeEvents: unknown[] };
      const content = document.querySelector('.cm-content') as HTMLElement & {
        cmTile?: { root?: { view?: { state: { doc: { toString(): string } } } } };
      };
      return {
        events: observed.__nativeImeEvents,
        sourceMode: document.querySelector('.workspace')?.getAttribute('data-mode'),
        source: content.cmTile?.root?.view?.state.doc.toString() ?? null,
        scrollTop: document.querySelector('.cm-scroller')?.scrollTop ?? null,
      };
    });
    await writeFile(join(output, 'events.json'), JSON.stringify({ errors, ...data }, null, 2));
  };
  await writeFile(join(output, 'session.json'), JSON.stringify({ ready: true, directory, output }));
  console.log(JSON.stringify({ ready: true, directory, output }));
  try {
    for (;;) {
      await report();
      try {
        await access(join(directory, 'finish'));
        break;
      } catch {
        await new Promise((done) => setTimeout(done, 1000));
      }
    }
    await report();
    await page.screenshot({ path: join(output, 'final-editor.png') });
  } finally {
    await editor.close();
  }
});
