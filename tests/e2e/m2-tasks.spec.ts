import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { launchNativeEditor } from './native-electron';
import {
  finishDesktopTrace,
  selectAllAndType,
  setDialogs,
  shortcut,
  type RunningEditor,
} from './electron-helpers';

test.use({ trace: 'off' });
let editor: RunningEditor;
let errors: string[];
test.beforeEach(async () => {
  editor = await launchNativeEditor();
  errors = [];
  editor.page.on('pageerror', (error) => errors.push(error.message));
  editor.page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await editor.app.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
});
// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, info) => {
  try {
    if (editor) {
      if (!editor.page.isClosed())
        await editor.page.screenshot({ path: info.outputPath('tasks.png') });
      if (errors.length) {
        await info.attach('renderer-errors', {
          body: JSON.stringify(errors),
          contentType: 'application/json',
        });
        const path = info.outputPath('runtime-error-trace.zip');
        await editor.app.context().tracing.stop({ path });
        await info.attach('runtime-error-trace', { path, contentType: 'application/zip' });
      } else await finishDesktopTrace(editor, info);
      expect(errors).toEqual([]);
    }
  } finally {
    await editor?.close();
  }
});

/** Observation only: edits below use keyboard, pointer, or explicit Chromium IME tests. */
async function snapshot(page: Page) {
  return page.locator('.cm-content').evaluate((element) => {
    const state = (
      element as HTMLElement & {
        cmTile?: {
          root?: {
            view?: {
              state: {
                doc: { toString(): string };
                selection: { ranges: Array<{ anchor: number; head: number }> };
              };
            };
          };
        };
      }
    ).cmTile?.root?.view?.state;
    if (!state) throw new Error('CodeMirror state unavailable');
    return {
      source: state.doc.toString(),
      ranges: state.selection.ranges.map(({ anchor, head }) => ({ anchor, head })),
    };
  });
}

test('task checkbox changes one marker, retains selection and nested preview, saves and undoes once', async () => {
  const { page, app, directory } = editor;
  const source = '- [ ] **first😀**\n  - [X] nested\n\n3. [x] numbered\n\nend';
  await selectAllAndType(page, source);
  const boxes = page.locator('.cm-content').getByRole('checkbox');
  await expect(boxes).toHaveCount(3);
  await expect(boxes.nth(0)).toHaveAttribute('aria-checked', 'false');
  await expect(boxes.nth(1)).toHaveAttribute('aria-checked', 'true');
  await setDialogs(app, { savePath: join(directory, 'tasks.md') });
  await shortcut(page, 'Shift+s');
  await expect
    .poll(() => readFile(join(directory, 'tasks.md'), 'utf8').catch(() => ''))
    .toBe(source);
  const before = await snapshot(page);
  await boxes.first().click();
  const expected = source.replace('[ ]', '[x]');
  await expect.poll(() => snapshot(page)).toEqual({ source: expected, ranges: before.ranges });
  await expect(boxes).toHaveCount(3);
  await expect(boxes.first()).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'true');
  expect(await readFile(join(directory, 'tasks.md'), 'utf8')).toBe(source);
  await shortcut(page, 's');
  await expect.poll(() => readFile(join(directory, 'tasks.md'), 'utf8')).toBe(expected);
  await shortcut(page, 'z');
  await expect.poll(() => snapshot(page)).toEqual(before);
  await boxes.nth(1).click();
  await expect.poll(async () => (await snapshot(page)).source).toBe(source.replace('[X]', '[ ]'));
  await shortcut(page, 'z');
  await expect.poll(async () => (await snapshot(page)).source).toBe(source);
});

test('Space and Enter toggle an accessible task and keep keyboard focus after widget replacement', async () => {
  const { page } = editor;
  const source = '- [ ] keyboard\n\nend';
  await selectAllAndType(page, source);
  const box = page.getByRole('checkbox', { name: '任务：keyboard', exact: true });
  await box.focus();
  await page.keyboard.press('Space');
  await expect.poll(async () => (await snapshot(page)).source).toBe(source.replace('[ ]', '[x]'));
  await expect(box).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await snapshot(page)).source).toBe(source);
  await expect(box).toBeFocused();
  await shortcut(page, 'z');
  await expect.poll(async () => (await snapshot(page)).source).toBe(source.replace('[ ]', '[x]'));
});

test('task label still reveals whole list source and a disconnected old checkbox cannot change new text', async () => {
  const { page } = editor;
  const source = '- [ ] first\n  - [x] nested\n\nend';
  await selectAllAndType(page, source);
  const stale = await page
    .getByRole('checkbox', { name: '任务：first', exact: true })
    .elementHandle();
  if (!stale) throw new Error('Missing checkbox');
  await page
    .locator('.cm-md-block-text')
    .filter({ hasText: /^first$/ })
    .click();
  await expect(page.locator('.cm-content').getByRole('checkbox')).toHaveCount(0);
  expect((await snapshot(page)).source).toBe(source);
  await shortcut(page, 'End');
  await page.keyboard.insertText('!');
  const before = await snapshot(page);
  await stale.evaluate((button) => (button as HTMLButtonElement).click());
  expect(await snapshot(page)).toEqual(before);
  await stale.dispose();
});

test('a synthetic active composition blocks a checkbox and commit restores normal task editing', async () => {
  const { page } = editor;
  const source = '- [ ] first\n\nend';
  await selectAllAndType(page, source);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  await expect.poll(async () => (await snapshot(page)).source).toBe(source + 'ni');
  const before = await snapshot(page);
  // Programmatic click avoids Chromium committing composition on a new native pointer gesture.
  await page
    .locator('.cm-content')
    .getByRole('checkbox')
    .evaluate((button: HTMLButtonElement) => button.click());
  expect(await snapshot(page)).toEqual(before);
  await cdp.send('Input.insertText', { text: '中' });
  await expect.poll(async () => (await snapshot(page)).source).toBe(source + '中');
  await page.locator('.cm-content').getByRole('checkbox').click();
  await expect
    .poll(async () => (await snapshot(page)).source)
    .toBe(source.replace('[ ]', '[x]') + '中');
  await test.info().attach('composition-test-scope', {
    body: JSON.stringify({
      nativeOsImeAcceptance: false,
      method: 'Chromium CDP imeSetComposition + guarded programmatic checkbox click',
    }),
    contentType: 'application/json',
  });
  await cdp.detach();
});
