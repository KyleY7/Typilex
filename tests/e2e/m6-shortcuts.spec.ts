import { test, expect } from '@playwright/test';
import { launchNativeEditor } from './native-electron';
import { editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, temporaryRoot, removeRunDirectory } from './electron-helpers';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';

test('shortcut conflict, replacement, disabling, restart and defaults', async () => {
  const info = test.info();
  test.setTimeout(90000);
  await mkdir(temporaryRoot, { recursive: true });
  const dir = await mkdtemp(join(temporaryRoot, 'keys-'));
  let editor: Awaited<ReturnType<typeof launchNativeEditor>> | undefined;
  try {
    for (const restart of [false, true]) {
      editor = await launchNativeEditor({ profile: join(dir, 'profile') });
      const { page } = editor;
      const dialog = page.locator('.shortcuts-dialog');
      const open = async () => {
        await page.getByRole('button', { name: '视图设置' }).click();
        await page.getByRole('button', { name: '快捷键…' }).click();
        await expect(dialog).toBeVisible();
      };
      const input = dialog.getByRole('textbox', { name: '快捷键 JSON' });
      const apply = () => dialog.getByText('应用', { exact: true }).click();
      if (!restart) {
        await open();
        await input.fill('{"粗体":"Ctrl+I"}');
        await apply();
        await expect(dialog.getByRole('alert')).toContainText('冲突');
        await input.fill('{"粗体":"Ctrl+Shift+B","斜体":"","新建文档":"F6"}');
        await page.screenshot({ path: info.outputPath('shortcuts.png'), scale: 'css' });
        await apply();
        await expect(dialog).toHaveCount(0);
      }
      await expect(page.locator('.new-document')).toHaveAttribute('data-hint', '新建文档 (F6)');
      await expect(page.locator('.format-actions button').first()).toHaveAttribute(
        'data-hint',
        '粗体 (Ctrl+Shift+B)',
      );
      await expect(page.locator('.format-actions button').nth(1)).toHaveAttribute(
        'data-hint',
        '斜体',
      );
      await selectAllAndType(page, 'Typilex');
      await page.keyboard.press('ControlOrMeta+a');
      for (const key of ['b', 'i', 'n']) await page.keyboard.press('ControlOrMeta+' + key);
      await expect(page.locator('.tab-strip [role=tab]')).toHaveCount(1);
      expect((await editorSnapshot(page)).source).toBe('Typilex');
      await page.keyboard.press('ControlOrMeta+Shift+b');
      await expect.poll(async () => (await editorSnapshot(page)).source).toBe('**Typilex**');
      await page.keyboard.press('F6');
      await expect(page.locator('.tab-strip [role=tab]')).toHaveCount(2);
      if (restart) {
        await open();
        await expect(input).toHaveValue(/F6/);
        await dialog.getByRole('button', { name: '恢复默认' }).click();
        await apply();
        await expect(dialog).toHaveCount(0);
        await page.keyboard.press('ControlOrMeta+n');
        await expect(page.locator('.tab-strip [role=tab]')).toHaveCount(3);
      }
      await editor.close();
      editor = undefined;
    }
  } finally {
    await editor?.close();
    await removeRunDirectory(dir);
  }
});
