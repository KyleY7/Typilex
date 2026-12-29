import { test, expect, editorSnapshot, openEditingTools } from './m2-editor-fixture';
import { writeFile, readFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { setDialogs, shortcut, selectAllAndType } from './electron-helpers';

test.use({ trace: 'off' });
test.beforeEach(openEditingTools);

test('YAML fields drive the display title and image destination without granting file permissions or rewriting custom metadata', async ({
  editor,
}, info) => {
  const { page, app, directory } = editor;
  const file = join(directory, 'project.md'),
    copy = join(directory, 'after.md');
  const raw =
    '\uFEFF---\r\n# keep comment\r\ntitle: "夏日计划"\ntypora-copy-images-to: ./图片资源\r\ncustom:\r\n  nested: [one, two, 9007199254740993]\r\n---\n\n正文';
  await writeFile(file, raw);
  await setDialogs(app, { openPaths: [file], savePath: copy });
  await shortcut(page, 'o');
  const heading = page.locator('.document-heading h1'),
    folder = page.locator('.image-destination');
  const tab = page.getByRole('tab', { selected: true });
  await expect(tab).toHaveText('project.md');
  await expect(heading).toHaveText('夏日计划');
  await expect(folder).toContainText('./图片资源');
  await expect(page).toHaveTitle('夏日计划 · project.md — Typilex');
  await page.screenshot({ path: info.outputPath('metadata.png') });
  const before = await editorSnapshot(page);
  const pane = page.locator('.cm-syntax-options');
  for (const enabled of [false, true]) {
    await pane.locator('summary').click();
    await pane.getByRole('checkbox', { name: 'YAML 元数据', exact: true }).setChecked(enabled);
    await pane.locator('summary').click();
    await expect(heading).toHaveText(enabled ? '夏日计划' : 'project.md');
    await expect(folder).toHaveCount(enabled ? 1 : 0);
    expect(await editorSnapshot(page)).toEqual(before);
  }
  await page.locator('.cm-content').focus();
  await shortcut(page, '/');
  await shortcut(page, 'Shift+S');
  await expect(tab).toHaveText('after.md');
  await expect(heading).toHaveText('夏日计划');
  expect(await readFile(copy, 'utf8')).toBe(raw);
  await expect(access(join(directory, '图片资源'))).rejects.toMatchObject({ code: 'ENOENT' });
  await selectAllAndType(page, '---\ntitle: [incomplete\n---\n\ntext');
  await expect(heading).toHaveText('after.md');
  await expect(folder).toHaveCount(0);
  await shortcut(page, 'z');
  await expect(heading).toHaveText('夏日计划');
  await expect(tab).toHaveAttribute('data-dirty', 'false');
  await page.getByRole('tab').first().click();
  await expect(heading).toHaveText('未命名');
  await expect(folder).toHaveCount(0);
});

test('metadata changes follow live edit and undo in source mode with a single editor', async ({
  editor,
}) => {
  const { page } = editor;
  await shortcut(page, '/');
  await selectAllAndType(page, '---\ntitle: "热更新"\n---\n\nbody');
  const heading = page.locator('.document-heading h1');
  await expect(heading).toHaveText('热更新');
  await shortcut(page, 'Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.insertText('标题');
  await expect(heading).toHaveText('热更新标题');
  await shortcut(page, 'z');
  await expect(heading).toHaveText('热更新');
  await expect(page.locator('.cm-content')).toHaveCount(1);
  await expect(page.getByRole('tab', { selected: true })).toHaveText('未命名 •');
});
