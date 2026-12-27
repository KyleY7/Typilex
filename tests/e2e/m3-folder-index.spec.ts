import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { mkdir, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { setDialogs, shortcut, selectAllAndType } from './electron-helpers';

test.use({ trace: 'off' });
test('search sidebar pages file names, drops stale queries and root results, keeps the editor selection and undo', async ({
  editor,
}) => {
  const { page, app, directory } = editor;
  const first = join(directory, '文档目录'),
    second = join(directory, 'other');
  await mkdir(join(first, 'sub'), { recursive: true });
  await mkdir(second);
  await Promise.all(
    Array.from({ length: 90 }, (_, i) =>
      writeFile(join(first, 'entry' + i + '.md'), 'document ' + i),
    ),
  );
  await writeFile(join(first, 'sub', '项目总结.md'), '# 项目');
  await writeFile(join(first, '.secret.md'), 'hidden');
  await writeFile(join(second, 'new-note.md'), 'fresh');
  await selectAllAndType(page, '# Original');
  const initial = await editorSnapshot(page);
  await shortcut(page, 'Shift+F');
  const panel = page.getByRole('region', { name: '搜索面板' });
  await expect(panel).toBeVisible();
  await setDialogs(app, { openPaths: [first] });
  await panel.getByRole('button', { name: '打开文件夹' }).click();
  const query = panel.getByRole('combobox'),
    list = panel.getByRole('listbox');
  await expect(query).toBeFocused();
  await expect(panel.getByRole('status')).toHaveText('91 个匹配');
  await expect(list.getByRole('option')).toHaveCount(80);
  await panel.getByRole('button', { name: '下一页' }).click();
  await expect(list.getByRole('option')).toHaveCount(11);
  await expect(list).toContainText('项目总结.md');
  await query.fill('sub/项目');
  await query.fill('entry42');
  await expect(list.getByRole('option')).toHaveCount(1);
  await expect(list).toContainText('entry42.md');
  await query.fill('secret');
  await expect(list).toHaveAttribute('aria-busy', 'false');
  await expect(list.getByRole('option')).toHaveCount(0);
  await query.fill('项目');
  await expect(list.getByRole('option')).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath('search-files.png') });
  expect(await editorSnapshot(page)).toEqual(initial);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('项目总结.md');
  expect((await editorSnapshot(page)).source).toBe('# 项目');
  await shortcut(page, 'Shift+F');
  await expect(query).toBeFocused();
  await expect(query).toHaveValue('项目');
  await setDialogs(app, { openPaths: [second] });
  await panel.getByRole('button', { name: '打开文件夹' }).click();
  await expect(list).toContainText('new-note.md');
  await expect(query).toHaveValue('');
  await expect(list).not.toContainText('项目总结.md');
  await page.getByRole('tab').first().click();
  expect(await editorSnapshot(page)).toEqual(initial);
  await shortcut(page, 'z');
  expect((await editorSnapshot(page)).source).toBe('');
});

test('Ctrl+P pages the granted folder, deduplicates live and recent documents and reports missing files', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const root = join(directory, 'work');
  await mkdir(join(root, 'notes'), { recursive: true });
  await Promise.all(
    Array.from({ length: 85 }, (_, i) => writeFile(join(root, 'sample' + i + '.md'), '# ' + i)),
  );
  const original = join(root, 'notes', 'Design Review.md');
  await writeFile(original, '# Design');
  await page.getByRole('button', { name: '文件树', exact: true }).click();
  await setDialogs(app, { openPaths: [root] });
  await page.getByRole('button', { name: '打开文件夹' }).click();
  await expect(page.getByRole('treeitem', { name: 'notes', exact: true })).toBeVisible();
  await shortcut(page, 'p');
  const dialog = page.getByRole('dialog', { name: '快速打开' }),
    input = dialog.getByRole('combobox');
  await expect(dialog.getByRole('status')).toContainText('86 个匹配');
  await dialog.getByRole('button', { name: '下一页' }).click();
  await expect(dialog.getByRole('option')).toHaveCount(6);
  await input.fill('notes Dsgn');
  await expect(dialog.getByRole('option')).toHaveCount(1);
  await expect(dialog.getByRole('option')).toContainText('文件夹');
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('tab', { selected: true })).toHaveText('Design Review.md');
  await shortcut(page, 'End');
  await page.keyboard.insertText('!');
  const snapshot = await editorSnapshot(page);
  await shortcut(page, 'p');
  await input.fill('Dsgn');
  await expect(dialog.getByRole('status')).toContainText('另有 0 个匹配');
  await expect(dialog.getByRole('option')).toHaveCount(1);
  await expect(dialog.getByRole('option')).toContainText('已打开');
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  expect(await editorSnapshot(page)).toEqual(snapshot);
  await expect(page.getByRole('tab')).toHaveCount(2);
  await shortcut(page, 'z');
  expect((await editorSnapshot(page)).source).toBe('# Design');
  await shortcut(page, 'w');
  await expect(page.getByRole('tab')).toHaveCount(1);
  await shortcut(page, 'p');
  await input.fill('Dsgn');
  await expect(dialog.getByRole('status')).toContainText('另有 0 个匹配');
  await expect(dialog.getByRole('option')).toHaveCount(1);
  await expect(dialog.getByRole('option')).toContainText('最近');
  await input.fill('sample81');
  await expect(dialog.getByRole('option')).toHaveCount(1);
  await expect(dialog.getByRole('option')).toContainText('sample81.md');
  await rename(join(root, 'sample81.md'), join(root, 'moved.md'));
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(input).toBeFocused();
  await expect(page.getByRole('tab')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
