import { test, expect, editorSnapshot, focusDocumentWindow } from './m2-editor-fixture';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setDialogs, shortcut, dialogCount, type RunningEditor } from './electron-helpers';

test.use({ trace: 'off' });

async function copy(editor: RunningEditor) {
  await focusDocumentWindow(editor);
  const count = await dialogCount(editor.app, 'save');
  await editor.app.evaluate(({ Menu, BrowserWindow }) => {
    const item = Menu.getApplicationMenu()
      ?.items.find((entry) => entry.label === '文件')
      ?.submenu?.items.find((entry) => entry.label === '保存副本…');
    if (!item || !item.enabled) throw new Error('Missing copy action');
    Reflect.apply(item.click, item, [item, BrowserWindow.getFocusedWindow(), {}]);
  });
  await expect.poll(() => dialogCount(editor.app, 'save')).toBe(count + 1);
  await expect(editor.page.getByRole('button', { name: '保存', exact: true })).toBeEnabled();
}

test('native Save Copy writes current mixed EOL bytes, while cancel and self-copy leave the source and history intact', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const file = join(directory, 'original.md'),
    target = join(directory, 'copy.md');
  const text = '\uFEFF# 第一版\r\n\r\n末行\n中文';
  await writeFile(file, text);
  await setDialogs(app, { openPaths: [file], savePath: null });
  await shortcut(page, 'o');
  const active = page.getByRole('tab', { selected: true });
  await expect(active).toHaveText('original.md');
  const id = await active.getAttribute('data-document-id');
  await shortcut(page, 'End');
  await page.keyboard.insertText('!');
  await page.keyboard.press('Shift+ArrowLeft');
  const before = await editorSnapshot(page);
  await copy(editor);
  expect(await editorSnapshot(page)).toEqual(before);
  await setDialogs(app, { savePath: file });
  await copy(editor);
  await expect(page.locator('.notice')).toContainText('副本不能覆盖当前文件');
  expect(await readFile(file, 'utf8')).toBe(text);
  await setDialogs(app, { savePath: target });
  await copy(editor);
  await expect(page.locator('.notice')).toContainText('copy.md');
  expect(await readFile(target, 'utf8')).toBe(text + '!');
  expect(await readFile(file, 'utf8')).toBe(text);
  await expect(active).toHaveAttribute('data-document-id', id!);
  await expect(active).toHaveAttribute('data-dirty', 'true');
  expect(await editorSnapshot(page)).toEqual(before);
  await shortcut(page, 'z');
  await expect(active).toHaveAttribute('data-dirty', 'false');
  await shortcut(page, 'End');
  await page.keyboard.insertText('?');
  await shortcut(page, 's');
  await expect(active).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(file, 'utf8')).toBe(text + '?');
  expect(await readFile(target, 'utf8')).toBe(text + '!');
});
