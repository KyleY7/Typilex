import { test, expect, editorSnapshot, focusDocumentWindow } from './m2-editor-fixture';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setDialogs, shortcut, selectAllAndType } from './electron-helpers';
import type { Page } from '@playwright/test';

test.use({ trace: 'off' });

test('tab drag and keyboard reorder retain active dirty content, identity, selection and history', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const files = ['A.md', 'B.md', 'C.md'].map((name) => join(directory, name));
  for (const file of files) await writeFile(file, '# text');
  await setDialogs(app, { openPaths: files });
  await shortcut(page, 'o');
  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(4);
  await shortcut(page, 'End');
  await page.keyboard.insertText('!');
  await page.keyboard.press('Shift+ArrowLeft');
  const current = page.getByRole('tab', { selected: true }),
    id = await current.getAttribute('data-document-id'),
    before = await editorSnapshot(page);
  await focusDocumentWindow(editor);
  await expect(current).toHaveAttribute('data-dirty', 'true');
  await tabs.nth(1).dragTo(tabs.nth(3), { steps: 12 });
  await expect(tabs).toHaveText(['未命名', 'B.md', 'C.md •', 'A.md']);
  await expect(current).toHaveAttribute('data-document-id', id!);
  expect(await editorSnapshot(page)).toEqual(before);
  await current.focus();
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  await expect(tabs).toHaveText(['未命名', 'C.md •', 'B.md', 'A.md']);
  await expect(current).toBeFocused();
  await expect(current).toHaveAttribute('data-document-id', id!);
  expect(await editorSnapshot(page)).toEqual(before);
  await tabs.last().click();
  await tabs.nth(1).click();
  expect(await editorSnapshot(page)).toEqual(before);
  await shortcut(page, 'z');
  expect((await editorSnapshot(page)).source).toBe('# text');
  await expect(current).toHaveAttribute('data-dirty', 'false');
});

test('reopening a saved file restores selection, mode and undo with mixed line endings under a new capability', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const path = join(directory, '混合 行尾.md'),
    bytes = Buffer.from('\uFEFF# Heading\r\n\r\nline1\n末尾');
  await writeFile(path, bytes);
  await setDialogs(app, { openPaths: [path] });
  await shortcut(page, 'o');
  const current = page.getByRole('tab', { selected: true });
  await expect(current).toHaveText('混合 行尾.md');
  const previous = await current.getAttribute('data-document-id');
  await shortcut(page, '/');
  await shortcut(page, 'End');
  await page.keyboard.insertText('你好');
  await shortcut(page, 's');
  await expect.poll(() => readFile(path)).toEqual(Buffer.concat([bytes, Buffer.from('你好')]));
  await page.keyboard.press('Shift+Home');
  const before = await editorSnapshot(page);
  expect(before.ranges[0].anchor).not.toBe(before.ranges[0].head);
  await shortcut(page, 'w');
  await expect(page.getByRole('tab')).toHaveCount(1);
  await shortcut(page, 'Shift+T');
  await expect(current).toHaveText('混合 行尾.md');
  await expect(current).not.toHaveAttribute('data-document-id', previous!);
  await expect(current).toHaveAttribute('data-dirty', 'false');
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'source');
  expect(await editorSnapshot(page)).toEqual(before);
  await shortcut(page, 'z');
  await expect(current).toHaveAttribute('data-dirty', 'true');
  expect((await editorSnapshot(page)).source).toBe('# Heading\n\nline1\n末尾');
  await shortcut(page, 's');
  await expect.poll(() => readFile(path)).toEqual(bytes);
});

test('closed file stack skips untitled, respects discard, newer disk bytes and an already open dirty tab', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const path = join(directory, 'disk.md');
  await writeFile(path, 'original');
  await setDialogs(app, { openPaths: [path], closeChoice: 'discard' });
  await shortcut(page, 'o');
  const current = page.getByRole('tab', { selected: true }),
    tabs = page.getByRole('tab');
  await expect(current).toHaveText('disk.md');
  await selectAllAndType(page, 'discard this');
  await shortcut(page, 'w');
  await expect(tabs).toHaveCount(1);
  await shortcut(page, 'w');
  await expect(tabs).toHaveCount(0);
  await shortcut(page, 'Shift+T');
  await expect(current).toHaveText('disk.md');
  expect((await editorSnapshot(page)).source).toBe('original');
  await shortcut(page, 'z');
  await shortcut(page, 'Shift+Z');
  expect((await editorSnapshot(page)).source).toBe('original');
  await shortcut(page, 'w');
  await expect(tabs).toHaveCount(0);
  await writeFile(path, 'changed externally');
  await shortcut(page, 'Shift+T');
  await expect(current).toHaveText('disk.md');
  expect((await editorSnapshot(page)).source).toBe('changed externally');
  await shortcut(page, 'w');
  await expect(tabs).toHaveCount(0);
  await setDialogs(app, { openPaths: [path] });
  await shortcut(page, 'o');
  await expect(current).toHaveText('disk.md');
  await selectAllAndType(page, 'keep this');
  const before = await editorSnapshot(page);
  await shortcut(page, 'Shift+T');
  await shortcut(page, 'Shift+T');
  await expect(page.getByRole('alert')).toContainText('没有可重新打开的文件');
  await expect(tabs).toHaveCount(1);
  await expect(current).toHaveAttribute('data-dirty', 'true');
  expect(await editorSnapshot(page)).toEqual(before);
});

test('clearing recent files also revokes the closed stack without changing open tabs', async ({
  editor,
}) => {
  const { page, app, directory } = editor;
  const file = join(directory, 'private.md');
  await writeFile(file, 'note');
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await expect(page.getByRole('tab')).toHaveCount(2);
  await shortcut(page, 'w');
  await expect(page.getByRole('tab')).toHaveCount(1);
  await shortcut(page, 'p');
  const clear = page.getByRole('button', { name: '清空最近文件' });
  await clear.click();
  await expect(clear).toBeDisabled();
  await expect(page.getByRole('combobox', { name: '搜索文件名或路径' })).toBeFocused();
  await page.keyboard.press('Escape');
  await shortcut(page, 'Shift+T');
  await expect(page.getByRole('alert')).toContainText('没有可重新打开的文件');
  await expect(page.getByRole('tab')).toHaveCount(1);
});

async function drop(page: Page, files: string[]) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const box = await page.locator('.cm-content').boundingBox();
    if (!box) throw Error('Editor not visible');
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const)
      await cdp.send('Input.dispatchDragEvent', {
        type,
        x: box.x + 16,
        y: box.y + 15,
        data: { items: [], files, dragOperationsMask: 1 },
      });
  } finally {
    await cdp.detach();
  }
}
test('browser file drops open real disk files and a folder, ignore a synthetic event and retain a live dirty tab', async ({
  editor,
}) => {
  const { page, directory } = editor;
  const folder = join(directory, '拖入 文件夹'),
    a = join(directory, 'A 名.md'),
    b = join(directory, 'B.md');
  await mkdir(folder);
  await writeFile(join(folder, 'inside.md'), 'tree');
  await writeFile(a, 'first');
  await writeFile(b, 'second');
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['fake'], 'fake.md'));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, cancelable: true }));
  });
  await expect(page.getByRole('tab')).toHaveCount(1);
  await drop(page, [a, b, folder]);
  await expect(page.getByRole('tab')).toHaveText(['未命名', 'A 名.md', 'B.md']);
  await expect(page.getByRole('treeitem', { name: 'inside.md', exact: true })).toBeVisible();
  expect((await editorSnapshot(page)).source).toBe('second');
  await selectAllAndType(page, 'dirty');
  const before = await editorSnapshot(page);
  await page.getByRole('tab').nth(1).click();
  await drop(page, [b]);
  await expect(page.getByRole('tab', { selected: true })).toHaveText('B.md •');
  await expect(page.getByRole('tab')).toHaveCount(3);
  expect(await editorSnapshot(page)).toEqual(before);
  await shortcut(page, 'z');
  expect((await editorSnapshot(page)).source).toBe('second');
  expect(await readFile(b, 'utf8')).toBe('second');
});
