import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, shortcut } from './electron-helpers';
import type { Page } from '@playwright/test';
test.use({ trace: 'off' });
async function mode(page: Page, name: string) {
  await page.getByRole('button', { name: '视图设置' }).click();
  await page
    .getByRole('group', { name: '编辑与窗口' })
    .getByRole('button', { name, exact: true })
    .click();
}
test('read only keeps navigation and blocks editing across source mode and tab switches', async ({
  editor: { page },
}) => {
  const text = 'Alpha\n\n- [ ] Task';
  await selectAllAndType(page, text);
  await mode(page, '只读模式');
  const input = page.locator('.cm-content');
  await expect(input).toHaveAttribute('contenteditable', 'false');
  await shortcut(page, 'Home');
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await editorSnapshot(page)).ranges[0].head).toBe(1);
  await page.keyboard.type('No');
  await page.keyboard.press('Backspace');
  await shortcut(page, 'b');
  await shortcut(page, 'z');
  await shortcut(page, '/');
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'source');
  await page.keyboard.type('No');
  expect((await editorSnapshot(page)).source).toBe(text);
  await shortcut(page, 'n');
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(input).toHaveAttribute('contenteditable', 'false');
  await mode(page, '只读模式');
  await page.getByRole('tab').first().click();
  await expect(input).toHaveAttribute('contenteditable', 'true');
  await shortcut(page, 'End');
  await page.keyboard.type('!');
  expect((await editorSnapshot(page)).source).toBe(text + '!');
});
test('focus highlights the current paragraph with no full document marks', async ({
  editor: { page },
}) => {
  await selectAllAndType(page, 'Alpha\nBeta\n\nGamma\n\n' + 'paragraph\n\n'.repeat(1200));
  await shortcut(page, 'Home');
  await mode(page, '专注模式');
  await expect(page.locator('.cm-line.writing-active').first()).toContainText('Alpha');
  expect(await page.locator('.cm-line.writing-active').count()).toBeLessThan(4);
  await expect(page.locator('.cm-line:not(.writing-active)').first()).toHaveCSS('opacity', '0.42');
  await mode(page, '专注模式');
  await expect(page.locator('.writing-active')).toHaveCount(0);
});
test('typewriter centers first and last lines, preserves manual scroll and restores chrome', async ({
  editor: { page },
}) => {
  await selectAllAndType(page, Array.from({ length: 200 }, (_, i) => '段落 ' + i).join('\n\n'));
  await mode(page, '打字机模式');
  const center = async () =>
    page.evaluate(() => {
      const box = document.querySelector('.cm-scroller')!.getBoundingClientRect(),
        caret = document.querySelector('.cm-cursor-primary')?.getBoundingClientRect();
      return caret ? Math.abs((box.top + box.bottom - caret.top - caret.bottom) / 2) : 1000;
    });
  await expect.poll(center).toBeLessThan(6);
  await shortcut(page, 'Home');
  await expect.poll(center).toBeLessThan(6);
  await page.keyboard.type('x');
  await expect.poll(center).toBeLessThan(6);
  await page.locator('.cm-scroller').hover();
  await page.mouse.wheel(0, 280);
  await expect
    .poll(() => page.locator('.cm-scroller').evaluate((el) => el.scrollTop))
    .toBeGreaterThan(150);
  await mode(page, '打字机模式');
  for (const name of ['工具栏', '状态栏']) await mode(page, name);
  await expect(page.locator('.file-actions')).toBeHidden();
  await expect(page.locator('.statusbar')).toBeHidden();
  for (const name of ['工具栏', '状态栏']) await mode(page, name);
  await expect(page.locator('.file-actions')).toBeVisible();
  await expect(page.locator('.statusbar')).toBeVisible();
});
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { launchNativeEditor } from './native-electron';
import { temporaryRoot, removeRunDirectory } from './electron-helpers';

test('writing and chrome preferences survive process restart without making documents read only', async () => {
  const dir = await mkdtemp(join(temporaryRoot, 'm4-mode-')),
    profile = join(dir, 'profile');
  let running: Awaited<ReturnType<typeof launchNativeEditor>> | undefined;
  try {
    running = await launchNativeEditor({ profile });
    for (const name of ['只读模式', '打字机模式', '专注模式', '工具栏', '状态栏'])
      await mode(running.page, name);
    await running.page.locator('.sidebar-toggle').click();
    await expect(running.page.locator('.sidebar')).toBeHidden();
    await running.close();
    running = await launchNativeEditor({ profile });
    const { page } = running;
    await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'true');
    await expect(page.locator('.workspace')).toHaveAttribute('data-typewriter', 'true');
    await expect(page.locator('.workspace')).toHaveAttribute('data-focus', 'true');
    await expect(page.locator('.file-actions')).toBeHidden();
    await expect(page.locator('.statusbar')).toBeHidden();
    await expect(page.locator('.sidebar-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.sidebar')).toBeHidden();
    await page.locator('.sidebar-toggle').click();
    await running.close();
    running = await launchNativeEditor({ profile });
    await expect(running.page.locator('.sidebar')).toBeVisible();
    await expect(running.page.locator('.sidebar-toggle')).toHaveAttribute('aria-expanded', 'true');
  } finally {
    await running?.close();
    await removeRunDirectory(dir);
  }
});
