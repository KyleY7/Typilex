import { test, expect } from '@playwright/test';
import { launchNativeEditor } from './native-electron';
import { editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, temporaryRoot, removeRunDirectory } from './electron-helpers';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
test('language changes preserve literal content, edit history, native menu and settings after restart', async () => {
  const info = test.info();
  await mkdir(temporaryRoot, { recursive: true });
  const dir = await mkdtemp(join(temporaryRoot, 'locale-'));
  try {
    for (const restart of [false, true]) {
      const editor = await launchNativeEditor({ profile: join(dir, 'profile') });
      try {
        const { app, page } = editor;
        const source = '文件 · 打开 · 粗体 · 设置 · {0}';
        await selectAllAndType(page, source);
        const original = await editorSnapshot(page);
        const dialog = page.locator('.preferences-dialog');
        const language = async (
          view: string,
          prefs: string,
          language: string,
          apply: string,
          locale: string,
          file: string,
        ) => {
          await page.getByRole('button', { name: view, exact: true }).click();
          await page.getByRole('button', { name: prefs, exact: true }).click();
          await dialog.getByLabel(language).selectOption(locale);
          await dialog.getByRole('button', { name: apply, exact: true }).click();
          await expect(dialog).toHaveCount(0);
          await expect(page.locator('html')).toHaveAttribute('lang', locale);
          await expect
            .poll(() =>
              app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map((i) => i.label)),
            )
            .toContain(file);
          expect(await editorSnapshot(page)).toEqual(original);
        };
        if (!restart) {
          await language('视图设置', '偏好设置…', '界面语言', '应用', 'en', 'File');
          await expect(page.locator('input[aria-label="Strict mode"]')).toHaveCount(1);
          await expect(page.locator('.tab-strip')).toContainText('Untitled');
          await expect(page.locator('.sidebar')).toContainText('Snow');
          await page.screenshot({ path: info.outputPath('english.png') });
          await language('View Settings', 'Preferences…', 'Language', 'Apply', 'zh-TW', '檔案');
        } else await expect(page.locator('html')).toHaveAttribute('lang', 'zh-TW');
        await expect(page.locator('input[aria-label="嚴格模式"]')).toHaveCount(1);
        await page.screenshot({ path: info.outputPath('traditional.png') });
        if (restart) await language('檢視設定', '偏好設定…', '介面語言', '應用', 'zh-CN', '文件');
        await page.locator('.cm-content').focus();
        await page.keyboard.press('ControlOrMeta+z');
        await expect.poll(async () => (await editorSnapshot(page)).source).toBe('');
      } finally {
        await editor.close();
      }
    }
  } finally {
    await removeRunDirectory(dir);
  }
});
