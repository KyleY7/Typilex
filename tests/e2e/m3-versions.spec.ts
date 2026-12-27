import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { writeFile, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setDialogs, shortcut, selectAllAndType } from './electron-helpers';

test.use({ trace: 'off' });

test('version preview is inert, blocks commands, and restores content with mixed EOL as one undoable edit', async ({
  editor,
}, info) => {
  const { page, app, directory } = editor;
  const file = join(directory, '旧文件.md');
  const original = '# 标题\r\n\r\n<img src=x onerror="throw 42">\n正文\r尾行';
  const bytes = Buffer.from('\uFEFF' + original);
  await writeFile(file, bytes);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  const versions = page.getByRole('button', { name: '历史版本', exact: true });
  const panel = page.getByRole('dialog', { name: '历史版本' });
  const restore = panel.getByRole('button', { name: '恢复到编辑器' });
  const tab = page.getByRole('tab', { selected: true });
  await versions.click();
  await expect(panel).toContainText('暂无可用版本');
  await expect(restore).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.cm-content')).toBeFocused({ timeout: 1500 });
  await selectAllAndType(page, 'new');
  await shortcut(page, 's');
  await expect(tab).toHaveAttribute('data-dirty', 'false');
  const saved = Buffer.from('\uFEFFnew');
  expect(await readFile(file)).toEqual(saved);
  await shortcut(page, 'End');
  await page.keyboard.insertText(' unsaved');
  await versions.click();
  await expect(restore).toBeEnabled();
  expect(await panel.locator('pre').textContent()).toBe(original.replace(/\r\n?/g, '\n'));
  await expect(panel.locator('img')).toHaveCount(0);
  await shortcut(page, 's');
  await shortcut(page, 'n');
  await shortcut(page, 'z');
  await expect(panel).toBeVisible();
  await expect(page.locator('[role="tab"]')).toHaveCount(2);
  expect((await editorSnapshot(page)).source).toBe('new unsaved');
  await page.screenshot({ path: info.outputPath('versions.png') });
  await restore.click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.cm-content')).toBeFocused({ timeout: 1500 });
  await expect(tab).toHaveAttribute('data-dirty', 'true');
  expect((await editorSnapshot(page)).source).toBe(original.replace(/\r\n?/g, '\n'));
  expect(await readFile(file)).toEqual(saved);
  await shortcut(page, 'z');
  expect((await editorSnapshot(page)).source).toBe('new unsaved');
  await shortcut(page, 'Shift+Z');
  expect((await editorSnapshot(page)).source).toBe(original.replace(/\r\n?/g, '\n'));
  await shortcut(page, 'z');
  expect((await editorSnapshot(page)).source).toBe('new unsaved');
  await shortcut(page, 'Shift+z');
  expect((await editorSnapshot(page)).source).toBe(original.replace(/\r\n?/g, '\n'));
  await shortcut(page, 's');
  await expect(tab).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(file)).toEqual(bytes);
  await versions.click();
  await expect(panel.locator('nav button')).toHaveCount(2);
  await expect(panel.locator('pre')).toHaveText('new');
  await panel.locator('nav button').last().click();
  await expect
    .poll(() => panel.locator('pre').textContent())
    .toBe(original.replace(/\r\n?/g, '\n'));
  await panel.getByRole('button', { name: '取消' }).click();
  await expect(tab).toHaveAttribute('data-dirty', 'false');
});

test('history rejects foreign paths and invalid data, offers other versions and detects encoding errors', async ({
  editor,
}) => {
  const { page, app, directory } = editor;
  const file = join(directory, 'version.md');
  await writeFile(file, Buffer.from('\uFEFFfirst'));
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  const tab = page.getByRole('tab', { selected: true });
  await expect(tab).toHaveText('version.md');
  const activeId = (await tab.getAttribute('data-document-id'))!;
  for (const value of ['second', 'third']) {
    await selectAllAndType(page, value);
    await shortcut(page, 's');
    await expect(tab).toHaveAttribute('data-dirty', 'false');
    expect(await readFile(file, 'utf8')).toBe('\uFEFF' + value);
  }
  const result = await page.evaluate(async (id) => {
    return Promise.all([
      window.desktop.listVersions('../version.md'),
      window.desktop.previewVersion({ id, versionId: '../outside' }),
      window.desktop.previewVersion({ id, versionId: '1700000000000', encoding: 'base64' }),
    ]);
  }, activeId);
  expect(result.map((value) => (value.ok ? null : value.error.code))).toEqual([
    'DOCUMENT_OWNERSHIP',
    'INVALID_ARGUMENT',
    'INVALID_ARGUMENT',
  ]);
  const root = join(directory, 'profile', 'backups');
  const [folder] = await readdir(root);
  const files = (await readdir(join(root, folder))).filter((name) => name.endsWith('.md')).sort();
  expect(files).toHaveLength(2);
  const corrupt = join(root, folder, files[1]);
  await writeFile(corrupt, Buffer.from('\uFEFFbroken'));
  await page.getByRole('button', { name: '历史版本', exact: true }).click();
  const panel = page.getByRole('dialog');
  await expect(panel.getByRole('alert')).toContainText('校验失败');
  const restore = panel.getByRole('button', { name: '恢复到编辑器' });
  await expect(restore).toBeDisabled();
  await panel.locator('nav button').last().click();
  await expect(panel.locator('pre')).toHaveText('first');
  await panel.locator('select').selectOption('windows-1252');
  await expect(panel.getByRole('alert')).toContainText('BOM');
  await expect(restore).toBeDisabled();
  await panel.locator('select').selectOption('UTF-8');
  await expect(restore).toBeEnabled();
  await restore.click();
  expect((await editorSnapshot(page)).source).toBe('first');
  expect(await readFile(file, 'utf8')).toBe('\uFEFFthird');
  expect(await readFile(corrupt, 'utf8')).toBe('\uFEFFbroken');
});
