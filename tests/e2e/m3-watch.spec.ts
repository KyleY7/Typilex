import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { writeFile, readFile, rename, unlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { setDialogs, shortcut, selectAllAndType, type RunningEditor } from './electron-helpers';
test.use({ trace: 'off' });

async function open(editor: RunningEditor) {
  const { app, page, directory } = editor;
  const path = join(directory, '外部 文档.md');
  await writeFile(path, '# old\n\nend');
  await setDialogs(app, { openPaths: [path] });
  await shortcut(page, 'o');
  const tab = page.getByRole('tab', { selected: true });
  await expect(tab).toHaveText('外部 文档.md');
  return { path, tab, dialog: page.getByRole('dialog', { name: '检测到外部修改' }) };
}

test('consecutive saves tolerate timestamp-only changes but never overwrite an external edit', async ({
  editor,
}) => {
  const { page } = editor;
  const { path, tab, dialog } = await open(editor);
  for (let i = 1; i <= 4; i++) {
    const value = '连续保存 ' + i;
    await selectAllAndType(page, value);
    await utimes(path, 1700000000, 1700000000 + i);
    await shortcut(page, 's');
    await shortcut(page, 's');
    await expect(tab).toHaveAttribute('data-dirty', 'false');
    expect(await readFile(path, 'utf8')).toBe(value);
    await expect(page.getByText(/磁盘文件已被外部修改/)).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
  }
  await selectAllAndType(page, '未保存的内容');
  await writeFile(path, '外部内容');
  await shortcut(page, 's');
  await expect(dialog).toBeVisible();
  expect(await readFile(path, 'utf8')).toBe('外部内容');
  expect((await editorSnapshot(page)).source).toBe('未保存的内容');
  await dialog.getByRole('button', { name: '保留本地修改' }).click();
  await expect(dialog).toHaveCount(0);
  await shortcut(page, 's');
  await expect(tab).toHaveAttribute('data-dirty', 'false');
  await expect(page.getByText(/磁盘文件已被外部修改/)).toHaveCount(0);
  expect(await readFile(path, 'utf8')).toBe('未保存的内容');
});

test('clean reload follows atomic replacement, keeps source mode and saves to the new identity without echo conflicts', async ({
  editor,
}) => {
  const { page, directory } = editor;
  const { path, tab, dialog } = await open(editor);
  const id = await tab.getAttribute('data-document-id');
  await shortcut(page, '/');
  await shortcut(page, 'End');
  await page.keyboard.press('Shift+ArrowLeft');
  const before = await editorSnapshot(page);
  const tmp = join(directory, 'tmp.md');
  await writeFile(tmp, '\uFEFF# 新标题\r\n\r\nend\n末行');
  await rename(tmp, path);
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('# 新标题\n\nend\n末行');
  expect((await editorSnapshot(page)).ranges).toEqual(before.ranges);
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'source');
  await expect(tab).toHaveAttribute('data-document-id', id!);
  await expect(tab).toHaveAttribute('data-dirty', 'false');
  await expect(page.getByTestId('document-status')).toContainText('UTF-8 BOM');
  await shortcut(page, 'End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('after');
  await shortcut(page, 's');
  await expect(tab).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(path, 'utf8')).toBe('\uFEFF# 新标题\r\n\r\nend\n末行\r\nafter');
  await page.keyboard.insertText('!');
  await page.waitForTimeout(850);
  await expect(dialog).toHaveCount(0);
  expect((await editorSnapshot(page)).source.endsWith('after!')).toBe(true);
  await writeFile(path, 'external after save');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '载入磁盘版本' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(tab).toHaveAttribute('data-dirty', 'false');
  expect((await editorSnapshot(page)).source).toBe('external after save');
  await shortcut(page, 'z');
  expect((await editorSnapshot(page)).source.endsWith('after!')).toBe(true);
  await expect(tab).toHaveAttribute('data-dirty', 'true');
});

test('dirty document defers a conflict, adopts the latest external baseline on request and backs it up before manual save', async ({
  editor,
}) => {
  const { page } = editor;
  const { path, dialog, tab } = await open(editor);
  await selectAllAndType(page, 'local changes');
  await writeFile(path, 'first external');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('自动保存已暂停');
  await page.getByRole('button', { name: '处理', exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '稍后处理' }).click();
  await expect(dialog).toHaveCount(0);
  await writeFile(path, 'second external');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '保留本地修改' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await readFile(path, 'utf8')).toBe('second external');
  expect((await editorSnapshot(page)).source).toBe('local changes');
  await expect(tab).toHaveAttribute('data-dirty', 'true');
  await shortcut(page, 's');
  await expect(tab).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(path, 'utf8')).toBe('local changes');
  await page.getByRole('button', { name: '历史版本', exact: true }).click();
  await expect(page.locator('.versions pre')).toHaveText('second external');
  await page.keyboard.press('Escape');
});

test('deleted file remains recoverable with Save As and subsequent changes follow only the new target', async ({
  editor,
}) => {
  const { page, directory, app } = editor;
  const { path, tab } = await open(editor);
  const target = join(directory, 'other.md');
  await setDialogs(app, { savePath: target });
  await unlink(path);
  const dialog = page.getByRole('dialog', { name: '文件已移动或删除' });
  await expect(dialog).toBeVisible();
  await expect(tab).toHaveAttribute('data-dirty', 'true');
  await dialog.getByRole('button', { name: '另存为…' }).click();
  await expect(tab).toHaveText('other.md');
  expect(await readFile(target, 'utf8')).toBe('# old\n\nend');
  await writeFile(path, 'ignored');
  await writeFile(target, 'active target');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('active target');
  await expect(tab).toHaveAttribute('data-dirty', 'false');
});

test('external changes do not interrupt CDP composition or another active tab', async ({
  editor,
}) => {
  const { page } = editor;
  const { path, dialog } = await open(editor);
  const cdp = await page.context().newCDPSession(page);
  await shortcut(page, 'End');
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  const during = await editorSnapshot(page);
  await writeFile(path, 'changed during composition');
  await page.waitForTimeout(850);
  await expect(dialog).toHaveCount(0);
  expect(await editorSnapshot(page)).toEqual(during);
  await cdp.send('Input.insertText', { text: '你' });
  await cdp.detach();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '载入磁盘版本' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('tab').first().click();
  await selectAllAndType(page, 'independent');
  await writeFile(path, 'background reload');
  await page.waitForTimeout(900);
  expect((await editorSnapshot(page)).source).toBe('independent');
  await page.getByRole('tab').last().click();
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('background reload');
});
