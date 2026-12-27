import { test, expect } from '@playwright/test';
import { launchNativeEditor } from './native-electron';
import { editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, temporaryRoot, removeRunDirectory } from './electron-helpers';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import JSON5 from 'json5';

test('global defaults preserve source and undo, migrate across restarts and seed new tabs', async () => {
  test.setTimeout(90000);
  await mkdir(temporaryRoot, { recursive: true });
  const dir = await mkdtemp(join(temporaryRoot, 'editor-preferences-'));
  let editor: Awaited<ReturnType<typeof launchNativeEditor>> | undefined;
  try {
    const profile = join(dir, 'profile');
    for (const restart of [false, true]) {
      editor = await launchNativeEditor({ profile });
      const { page } = editor;
      const dialog = page.locator('.preferences-dialog');
      const open = async () => {
        await page.getByRole('button', { name: '视图设置' }).click();
        await page.getByRole('button', { name: '偏好设置…' }).click();
        await expect(dialog).toBeVisible();
      };
      const section = (name: string) => dialog.getByRole('button', { name, exact: true }).click();
      const select = (name: string, value: string) => dialog.getByLabel(name).selectOption(value);
      const apply = async () => {
        await section('应用');
        await expect(dialog).toHaveCount(0);
      };
      const source = 'Hello 中文';
      await selectAllAndType(page, source);
      const original = await editorSnapshot(page);
      await open();
      if (!restart) {
        await select('窗口样式', 'true');
        await select('默认侧边栏', 'outline');
        await dialog.getByLabel('状态栏常显字数').check();
        await section('编辑器');
        await select('缩进宽度', '4');
        await select('默认复制格式', 'copyMarkdown');
        await dialog.getByLabel('自动配对括号和引号').uncheck();
        await dialog.getByLabel('自动提示 Emoji').uncheck();
        await dialog.getByLabel('打字机模式下光标居中').check();
        await section('Markdown');
        await select('标题样式', 'setext');
        await select('无序列表符号', '*');
        await dialog.getByLabel('严格模式').uncheck();
        await dialog.getByLabel('公式自动编号').check();
        await dialog.getByLabel('代码围栏行号').check();
        await page.screenshot({ path: test.info().outputPath('preferences.png'), scale: 'css' });
        await apply();
      } else {
        await expect(dialog.getByLabel('窗口样式')).toHaveValue('true');
        await expect(dialog.getByLabel('状态栏常显字数')).toBeChecked();
        await section('编辑器');
        await expect(dialog.getByLabel('默认复制格式')).toHaveValue('copyMarkdown');
        await expect(dialog.getByLabel('缩进宽度')).toHaveValue('4');
        await section('取消');
      }
      await expect(page.locator('.workspace')).toHaveAttribute('data-typewriter', 'true');
      await expect(page.locator('.status-details')).toContainText('7 字');
      await expect(page.locator('input[aria-label="严格模式"]')).not.toBeChecked();
      await expect(page.locator('input[aria-label="自动显示 Emoji 建议"]')).not.toBeChecked();
      expect(await editorSnapshot(page)).toEqual(original);
      const config = JSON5.parse(await readFile(join(profile, 'config.json5'), 'utf8'));
      expect(config.editor).toMatchObject({
        strict: false,
        lineNumbers: true,
        numbering: true,
        sidebar: 'outline',
        indent: 4,
      });
      await page.locator('.cm-content').focus();
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(async () => (await editorSnapshot(page)).source).toBe('');
      await page.keyboard.press('ControlOrMeta+n');
      await expect(page.locator('.tab-strip [role=tab]')).toHaveCount(2);
      await page.keyboard.type('(');
      await expect.poll(async () => (await editorSnapshot(page)).source).toBe('(');
      await page.keyboard.press('ControlOrMeta+1');
      await expect.poll(async () => (await editorSnapshot(page)).source).toMatch(/^\(\n=+/);
      await editor.close();
      editor = undefined;
    }
  } finally {
    await editor?.close();
    await removeRunDirectory(dir);
  }
});
