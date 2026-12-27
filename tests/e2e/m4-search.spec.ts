import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setDialogs, shortcut, selectAllAndType } from './electron-helpers';
test.use({ trace: 'off' });
test('background tab uses its own revision, preview and undo, and read only hides replacement', async ({
  editor: { app, page, directory },
}) => {
  const root = join(directory, 'project'),
    one = join(root, 'one.md'),
    two = join(root, 'two.md');
  await mkdir(root);
  await writeFile(one, 'old one');
  await writeFile(two, 'old two');
  for (const [file, label] of [
    [one, 'one.md'],
    [two, 'two.md'],
  ]) {
    await setDialogs(app, { openPaths: [file] });
    await shortcut(page, 'o');
    await expect(page.getByRole('tab', { selected: true })).toHaveText(label);
    await selectAllAndType(page, 'new ' + label);
  }
  await shortcut(page, 'Shift+F');
  const panel = page.getByRole('region', { name: '搜索面板' });
  await setDialogs(app, { openPaths: [root] });
  await panel.getByRole('button', { name: '打开文件夹' }).click();
  await panel.getByRole('button', { name: '正文', exact: true }).click();
  const query = panel.getByLabel('搜索文件夹正文');
  await query.fill('old');
  await expect(panel.getByRole('status')).toContainText('搜索完成 · 0 处');
  await query.fill('NEW');
  await expect(panel.getByRole('status')).toContainText('搜索完成 · 2 处');
  await panel.getByLabel('文件夹替换文本').fill('changed');
  await panel.getByRole('button', { name: '预览替换' }).click();
  await expect(panel).toContainText('可替换 2 / 2');
  await page.locator('.cm-content').focus();
  await shortcut(page, 'End');
  await page.keyboard.insertText('!');
  await panel.getByRole('button', { name: '确认替换' }).click();
  await expect(panel).toContainText('已替换 1 / 2');
  expect((await editorSnapshot(page)).source).toBe('new two.md!');
  await page.getByRole('tab', { name: /one.md/ }).click();
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('changed one.md');
  await page.locator('.cm-content').focus();
  await shortcut(page, 'z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('new one.md');
  expect(await readFile(one, 'utf8')).toBe('old one');
  await page.getByRole('button', { name: '视图设置' }).click();
  await page
    .getByRole('group', { name: '编辑与窗口' })
    .getByRole('button', { name: '只读模式' })
    .click();
  await expect(panel.getByLabel('文件夹替换文本')).toHaveCount(0);
});
test('folder search jumps in dirty text, previews, skips external conflicts and undoes per tab', async ({
  editor: { app, page, directory },
}) => {
  const root = join(directory, '正文'),
    live = join(root, 'live.md'),
    disk = join(root, 'disk.md'),
    external = join(root, 'external.md');
  await mkdir(root);
  await writeFile(live, 'saved');
  await writeFile(disk, '\uFEFF🙂示例\r\n示例\n');
  await writeFile(external, '示例');
  await setDialogs(app, { openPaths: [live] });
  await shortcut(page, 'o');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('live.md');
  await selectAllAndType(page, '当前示例');
  await shortcut(page, 'Shift+F');
  const panel = page.getByRole('region', { name: '搜索面板' });
  await setDialogs(app, { openPaths: [root] });
  await panel.getByRole('button', { name: '打开文件夹' }).click();
  await panel.getByRole('button', { name: '正文', exact: true }).click();
  const query = panel.getByLabel('搜索文件夹正文');
  await query.fill('示例');
  await expect(panel.getByRole('status')).toContainText('搜索完成 · 4 处');
  await panel.getByRole('button', { name: /当前示例/ }).click();
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0])
    .toMatchObject({ anchor: 2, head: 4 });
  await panel.getByLabel('文件夹替换文本').fill('替换');
  await panel.getByRole('button', { name: '预览替换' }).click();
  await expect(panel).toContainText('可替换 3 / 3');
  await page.screenshot({ path: test.info().outputPath('preview.png') });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 480));
  await expect(panel.getByRole('button', { name: '确认替换' })).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath('preview-small.png') });
  expect(await readFile(disk, 'utf8')).toBe('\uFEFF🙂示例\r\n示例\n');
  await writeFile(external, '示例\n新内容');
  await panel.getByRole('button', { name: '确认替换' }).click();
  await expect(panel).toContainText('已替换 2 / 3');
  expect(await readFile(external, 'utf8')).toBe('示例\n新内容');
  expect(await readFile(live, 'utf8')).toBe('saved');
  expect(await readFile(disk, 'utf8')).toBe('\uFEFF🙂替换\r\n替换\n');
  expect((await editorSnapshot(page)).source).toBe('当前替换');
  await page.locator('.cm-content').focus();
  await shortcut(page, 'z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('当前示例');
  await query.fill('替换');
  await expect(panel.getByRole('status')).toContainText('搜索完成 · 2 处');
  await panel.getByRole('button', { name: /🙂替换/ }).click();
  await expect(page.getByRole('tab', { selected: true })).toHaveText('disk.md');
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0])
    .toMatchObject({ anchor: 2, head: 4 });
});
