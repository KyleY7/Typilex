import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, shortcut } from './electron-helpers';
test.use({ trace: 'off' });
test('single replacement advances over zero-length matches and preserves Unicode', async ({
  editor: { page },
}) => {
  await selectAllAndType(page, '😀x');
  await shortcut(page, 'Home');
  await shortcut(page, 'h');
  const panel = page.getByRole('region', { name: '文内查找' });
  await panel.getByRole('button', { name: '正则表达式' }).click();
  await panel.getByLabel('查找内容').fill('(?=.)');
  await panel.getByLabel('替换内容').fill('!');
  await expect(panel.getByRole('status')).toHaveText('1 / 2');
  await panel.getByRole('button', { name: '替换', exact: true }).click();
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('!😀x');
  await expect(panel.getByRole('status')).toHaveText('3 / 3');
  await panel.getByLabel('替换内容').press('Enter');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('!😀!x');
  await panel.getByLabel('查找内容').press('Escape');
  await shortcut(page, 'z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('!😀x');
});
test('find wraps, respects case, replaces capture groups and undoes in one step', async ({
  editor: { page },
}) => {
  const text = 'Alpha 1 alpha 2 Alpha 3';
  await selectAllAndType(page, text);
  await shortcut(page, 'Home');
  await shortcut(page, 'h');
  const query = page.getByRole('textbox', { name: '查找内容' });
  await expect(query).toBeFocused();
  await query.fill('Alpha');
  const panel = page.getByRole('region', { name: '文内查找' });
  const status = panel.getByRole('status');
  await expect(status).toHaveText('1 / 3');
  await query.press('Shift+Enter');
  await expect(status).toHaveText('3 / 3');
  await expect.poll(async () => (await editorSnapshot(page)).ranges[0].anchor).toBe(16);
  await query.press('Enter');
  await expect(status).toHaveText('1 / 3');
  await panel.getByRole('button', { name: '区分大小写' }).click();
  await expect(status).toHaveText('1 / 2');
  await panel.getByRole('button', { name: '正则表达式' }).click();
  await query.fill('Alpha (');
  await expect(status).toHaveText('正则表达式无效。');
  await query.fill('Alpha ([0-9])');
  await page.getByRole('textbox', { name: '替换内容' }).fill('第$1次');
  await panel.getByRole('button', { name: '全部替换' }).click();
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('第1次 alpha 2 第3次');
  await query.press('Escape');
  await shortcut(page, 'z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(text);
});
test('selection boundary is frozen, scoped replace all does not touch the suffix', async ({
  editor: { page },
}) => {
  await selectAllAndType(page, 'ab ab ab');
  await shortcut(page, 'Home');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
  await shortcut(page, 'h');
  const query = page.getByRole('textbox', { name: '查找内容' });
  await expect(query).toHaveValue('ab ab');
  await page.getByRole('button', { name: '仅选区' }).click();
  await query.fill('ab');
  await page.getByRole('textbox', { name: '替换内容' }).fill('中文');
  await expect(page.locator('.find-panel [role=status]')).toHaveText('1 / 2');
  await page.getByRole('button', { name: '全部替换' }).click();
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('中文 中文 ab');
  await expect(page.locator('.find-panel [role=status]')).toHaveText('无匹配');
  await shortcut(page, 'n');
  await expect(query).toHaveCount(0);
});
