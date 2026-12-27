import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { readFile, writeFile, mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { launchNativeEditor } from './native-electron';
import {
  setDialogs,
  shortcut,
  selectAllAndType,
  dialogCount,
  temporaryRoot,
  removeRunDirectory,
} from './electron-helpers';
import type { Page } from '@playwright/test';

test.use({ trace: 'off' });

async function configure(
  page: Page,
  mode: '关闭' | '定时保存' | '窗口失去焦点时',
  onSwitch = false,
) {
  await page.getByRole('button', { name: /^自动保存 ·/ }).click();
  const panel = page.getByRole('dialog', { name: '自动保存' });
  await panel.getByRole('radio', { name: mode, exact: true }).check();
  if (mode === '定时保存') await panel.getByRole('spinbutton').fill('5');
  await panel.getByRole('checkbox').setChecked(onSwitch);
  await panel.getByRole('button', { name: '应用' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.cm-content')).toBeFocused();
}

test('file switch saves the outgoing tab, skips untitled files and keeps a restored version off disk', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const file = join(directory, 'switch.md');
  await writeFile(file, '# old');
  await expect(page.getByRole('button', { name: '自动保存 · 关', exact: true })).toBeVisible();
  await selectAllAndType(page, 'never named');
  await configure(page, '关闭', true);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  const tabs = page.getByRole('tab');
  await expect(tabs.last()).toHaveText('switch.md');
  await selectAllAndType(page, 'new value');
  await tabs.first().click();
  await expect.poll(() => readFile(file, 'utf8')).toBe('new value');
  await expect(tabs.last()).toHaveAttribute('data-dirty', 'false');
  expect((await editorSnapshot(page)).source).toBe('never named');
  await tabs.last().click();
  await page.getByRole('button', { name: '历史版本', exact: true }).click();
  await page.getByRole('button', { name: '恢复到编辑器' }).click();
  await expect(page.getByTestId('document-status')).toContainText('请手动保存');
  await tabs.first().click();
  await tabs.last().click();
  expect((await editorSnapshot(page)).source).toBe('# old');
  await expect(tabs.last()).toHaveAttribute('data-dirty', 'true');
  expect(await readFile(file, 'utf8')).toBe('new value');
  await shortcut(page, 's');
  await expect(tabs.last()).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(file, 'utf8')).toBe('# old');
  expect(await dialogCount(app, 'save')).toBe(0);
});

test('timed autosave waits for CDP composition and writes committed text with the original BOM only', async ({
  editor,
}) => {
  test.setTimeout(30000);
  const { page, app, directory } = editor;
  const file = join(directory, '定时.md');
  const raw = '\uFEFF初始\r\n末尾';
  await writeFile(file, raw);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('定时.md');
  await configure(page, '定时保存');
  await shortcut(page, 'End');
  await page.keyboard.insertText('!');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('初始\n末尾!');
  await page.bringToFront();
  await expect
    .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused()))
    .toBe(true);
  await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
  const observation = await page.locator('.cm-content').evaluateHandle((el) => {
    const context = (el as HTMLElement & { editContext?: EventTarget }).editContext ?? el;
    const events: Array<{ type: string; time: number; focused: boolean }> = [];
    const observe = (event: Event) =>
      events.push({ type: event.type, time: performance.now(), focused: document.hasFocus() });
    for (const type of ['compositionstart', 'compositionend', 'textupdate', 'compositionupdate'])
      context.addEventListener(type, observe);
    for (const type of ['focus', 'blur']) window.addEventListener(type, observe);
    return events;
  });
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.imeSetComposition', {
      text: 'zhong',
      selectionStart: 5,
      selectionEnd: 5,
    });
    // Observe a whole configured timer period with a pending composition.
    await page.waitForTimeout(5400);
    const events = await observation.jsonValue();
    await writeFile(test.info().outputPath('pending-input.json'), JSON.stringify(events));
    await test.info().attach('pending-input.json', {
      body: JSON.stringify(events),
      contentType: 'application/json',
    });
    expect(events.filter((e) => e.type === 'compositionstart')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'compositionend')).toHaveLength(0);
    expect(await readFile(file, 'utf8')).toBe(raw);
    await cdp.send('Input.insertText', { text: '中' });
    await expect.poll(() => readFile(file, 'utf8'), { timeout: 6500 }).toBe(raw + '!中');
    expect((await observation.jsonValue()).filter((e) => e.type === 'compositionend')).toHaveLength(
      1,
    );
    await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
  } finally {
    await cdp.detach();
    await observation.dispose();
  }
});

test('real window blur autosaves and persists preferences across a clean restart; external edits survive', async () => {
  test.setTimeout(60000);
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'm3-blur-')),
    profile = join(directory, 'profile'),
    file = join(directory, 'blur.md');
  let editor: Awaited<ReturnType<typeof launchNativeEditor>> | undefined;
  try {
    await writeFile(file, 'first');
    editor = await launchNativeEditor({ profile });
    await configure(editor.page, '窗口失去焦点时');
    await editor.close();
    editor = await launchNativeEditor({ profile });
    const { page, app } = editor;
    await expect(page.getByRole('button', { name: '自动保存 · 失焦', exact: true })).toBeVisible();
    await setDialogs(app, { openPaths: [file] });
    await shortcut(page, 'o');
    await expect(page.getByRole('tab', { selected: true })).toHaveText('blur.md');
    await selectAllAndType(page, 'saved on blur');
    expect(await readFile(file, 'utf8')).toBe('first');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized()),
      )
      .toBe(true);
    await expect.poll(() => readFile(file, 'utf8')).toBe('saved on blur');
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.restore();
      win.focus();
    });
    await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
    await selectAllAndType(page, 'local');
    await writeFile(file, 'outside');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].blur());
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused()))
      .toBe(false);
    await expect(page.getByRole('dialog', { name: '检测到外部修改' })).toBeVisible();
    expect(await readFile(file, 'utf8')).toBe('outside');
    await page.getByRole('button', { name: '稍后处理' }).click();
    await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'true');
  } finally {
    await editor?.close();
    await removeRunDirectory(directory);
  }
});

test('corrupt preferences leave the editor usable and the config byte-identical', async () => {
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'm3-invalid-autosave-')),
    profile = join(directory, 'profile'),
    file = join(profile, 'config.json5');
  await mkdir(profile);
  await writeFile(file, '{schema:1, autosave:');
  let editor: Awaited<ReturnType<typeof launchNativeEditor>> | undefined;
  try {
    editor = await launchNativeEditor({ profile });
    const { page } = editor;
    await expect(page.locator('.notice')).toContainText('config.json5');
    await page.getByRole('button', { name: '自动保存 · 关', exact: true }).click();
    await page.getByRole('radio', { name: '定时保存' }).check();
    await page.getByRole('button', { name: '应用' }).click();
    await expect(page.getByRole('dialog').getByRole('alert')).toContainText('原文件已保留');
    await page.keyboard.press('Escape');
    await page.keyboard.insertText('still editable');
    expect((await editorSnapshot(page)).source).toBe('still editable');
    expect(await readFile(file, 'utf8')).toBe('{schema:1, autosave:');
  } finally {
    await editor?.close();
    await removeRunDirectory(directory);
  }
});
