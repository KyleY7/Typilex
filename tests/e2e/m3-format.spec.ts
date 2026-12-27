import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { activeTab, shortcut, setDialogs, type RunningEditor } from './electron-helpers';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test.use({ trace: 'off' });
async function open({ app, page, directory }: RunningEditor, text: string) {
  const file = join(directory, 'format.md');
  await writeFile(file, text);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await expect(activeTab(page)).toHaveText('format.md');
  return file;
}

test('status bar converts mixed endings, undo restores exact bytes and detach preserves defaults', async ({
  editor,
}) => {
  const { page } = editor;
  const raw = '甲\r\n乙\n丙\r末行';
  const file = await open(editor, raw);
  const ending = page.getByRole('combobox', { name: '转换全文换行方式' });
  await shortcut(page, 'End');
  await page.keyboard.press('Shift+ArrowLeft');
  const before = await editorSnapshot(page);
  await ending.selectOption('LF');
  await expect(activeTab(page)).toHaveAttribute('data-dirty', 'true');
  expect(await editorSnapshot(page)).toEqual(before);
  await shortcut(page, 'z');
  await expect(activeTab(page)).toHaveAttribute('data-dirty', 'false');
  await shortcut(page, 'Shift+Z');
  await expect(activeTab(page)).toHaveAttribute('data-dirty', 'true');
  const pending = page.context().waitForEvent('page', { timeout: 12000 });
  await page.locator('.tab-group.active .tab-detach').click();
  const target = await pending;
  await expect(activeTab(target)).toHaveAttribute('title', file);
  await target.bringToFront();
  await target.locator('.cm-content').focus();
  await shortcut(target, 's');
  await expect(activeTab(target)).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(file, 'utf8')).toBe(before.source);
  await shortcut(target, 'z');
  await expect(activeTab(target)).toHaveAttribute('data-dirty', 'true');
  await shortcut(target, 's');
  await expect(activeTab(target)).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(file, 'utf8')).toBe(raw);
  await target.getByRole('combobox', { name: '转换全文换行方式' }).selectOption('CRLF');
  await shortcut(target, 'End');
  await target.keyboard.press('Enter');
  await shortcut(target, 's');
  await expect(activeTab(target)).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(file, 'utf8')).toBe('甲\r\n乙\r\n丙\r\n末行\r\n');
});

test('explicit reopen updates recent encoding, refuses dirty reload, saves in the selected encoding', async ({
  editor,
}) => {
  const { page } = editor;
  const file = await open(editor, 'café\r\n');
  const id = await activeTab(page).getAttribute('data-document-id');
  const encoding = page.getByRole('combobox', { name: '选择编码重新打开' });
  await encoding.selectOption('windows-1252');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('cafÃ©\n');
  const recent = await page.evaluate(() => window.desktop.recentFiles());
  expect(recent.ok && recent.value[0].encoding).toBe('windows-1252');
  await expect(activeTab(page)).toHaveAttribute('data-document-id', id!);
  await expect(activeTab(page)).toHaveAttribute('data-dirty', 'false');
  await shortcut(page, 'End');
  await page.keyboard.insertText('€');
  await encoding.selectOption('UTF-8');
  await expect(page.getByText('请先保存修改并处理磁盘冲突，再选择编码重新打开。')).toBeVisible();
  expect((await editorSnapshot(page)).source).toBe('cafÃ©\n€');
  expect(await readFile(file, 'utf8')).toBe('café\r\n');
  await page.locator('.cm-content').focus();
  await shortcut(page, 's');
  await expect(activeTab(page)).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(file)).toEqual(
    Buffer.concat([Buffer.from('café\r\n'), Buffer.from([128])]),
  );
  await encoding.selectOption('UTF-8');
  await expect(page.getByText(/非法 UTF-8/)).toBeVisible();
  expect((await editorSnapshot(page)).source).toBe('cafÃ©\n€');
  await page.locator('.cm-content').focus();
  await shortcut(page, 'w');
  await expect(activeTab(page)).not.toHaveAttribute('data-document-id', id!);
  await shortcut(page, 'Shift+T');
  await expect(activeTab(page)).toHaveText('format.md');
  expect((await editorSnapshot(page)).source).toBe('cafÃ©\n€');
});
