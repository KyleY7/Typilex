import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, shortcut } from './electron-helpers';
test.use({ trace: 'off' });
test('source counts use logical Unicode characters and close on Escape or a new tab', async ({
  editor: { page },
}) => {
  await selectAllAndType(page, '汉字 𠮷 😀\n〇\tA');
  const button = page.getByRole('button', { name: '文档统计', exact: true });
  const panel = page.getByRole('dialog', { name: '文档统计' });
  await button.click();
  await expect(panel.locator('dd')).toHaveText(['3', '4', '10', '6', '2']);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(button).toBeFocused();
  await button.click();
  await shortcut(page, 'n');
  await expect(panel).toHaveCount(0);
  await button.click();
  await expect(panel.locator('dd')).toHaveText(['0', '0', '0', '0', '1']);
});
test('quick outline can jump without disabling the sidebar outline or losing undo', async ({
  editor: { page },
}) => {
  const source = '# First\n\n## Child\n\n# Last';
  await selectAllAndType(page, source);
  await page.getByRole('button', { name: '大纲', exact: true }).click();
  const side = page.locator('.sidebar .outline-panel');
  await expect(side.getByRole('treeitem')).toHaveCount(3);
  await page.getByRole('button', { name: '快速大纲' }).click();
  const panel = page.getByRole('dialog', { name: '快速大纲' });
  await panel.getByRole('button', { name: '跳转到 Child' }).click();
  await expect(panel).toHaveCount(0);
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0].head)
    .toBe(source.indexOf('##'));
  await page.keyboard.press('End');
  await page.keyboard.type('2');
  await expect(side.getByRole('button', { name: '跳转到 Child2' })).toBeVisible();
  await shortcut(page, 'z');
  await expect(side.getByRole('button', { name: '跳转到 Child', exact: true })).toBeVisible();
});
