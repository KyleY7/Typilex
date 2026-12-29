import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { activeTab, setDialogs, shortcut, selectAllAndType } from './electron-helpers';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

test.use({ trace: 'off' });
test('dragging a background tab out of the strip opens it separately without changing the active document', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, '独立草稿');
  const id = await activeTab(page).getAttribute('data-document-id');
  await shortcut(page, 'n');
  await expect(page.getByRole('tab')).toHaveCount(2);
  await selectAllAndType(page, '原窗口');
  const before = await editorSnapshot(page);
  const targetPromise = page.context().waitForEvent('page', { timeout: 12000 });
  await page.getByRole('tab').first().dragTo(page.locator('.document-heading'));
  const target = await targetPromise;
  await expect(activeTab(target)).toHaveAttribute('data-document-id', id!);
  await expect(activeTab(target)).toHaveAttribute('data-dirty', 'true');
  await expect(page.getByRole('tab')).toHaveCount(1);
  expect(await editorSnapshot(page)).toEqual(before);
  expect((await editorSnapshot(target)).source).toBe('独立草稿');
});
async function detach(page: Page, keyboard = false) {
  const pending = page.context().waitForEvent('page', { timeout: 12000 });
  if (keyboard) await shortcut(page, 'Shift+N');
  else await page.locator('.tab-group.active .tab-detach').click();
  const target = await pending;
  await expect(target.locator('[data-ready="true"]')).toBeVisible();
  await expect(target.getByRole('tab')).toHaveCount(1);
  await target.bringToFront();
  return target;
}
test('detach transfers one owner, exact source, selection, undo and watcher through two windows', async ({
  editor,
}, info) => {
  const { app, page, directory } = editor;
  const file = join(directory, '迁移.md'),
    raw = '\uFEFF# 文章\r\n\r\n正文\n末行';
  await writeFile(file, raw);
  await selectAllAndType(page, 'keep local');
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await expect(activeTab(page)).toHaveText('迁移.md');
  await shortcut(page, '/');
  await shortcut(page, 'End');
  await page.keyboard.insertText('改动');
  await page.keyboard.press('Shift+ArrowLeft');
  const before = await editorSnapshot(page),
    id = (await activeTab(page).getAttribute('data-document-id'))!;
  const target = await detach(page);
  await expect(activeTab(page)).toHaveText('未命名 •');
  expect((await editorSnapshot(page)).source).toBe('keep local');
  expect(await editorSnapshot(target)).toEqual(before);
  await expect(activeTab(target)).toHaveAttribute('data-document-id', id);
  await expect(activeTab(target)).toHaveAttribute('data-dirty', 'true');
  await expect(target.getByRole('button', { name: '源码模式', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(target.locator('.workspace')).toHaveAttribute('data-mode', 'source');
  await target.screenshot({ path: info.outputPath('detached.png') });
  const attacks = await page.evaluate(
    async (id) => [
      await window.desktop.releaseDocument(id),
      await window.desktop.clearDraft({ id, revision: 99, ownershipEpoch: 0 }),
      await window.desktop.rejectTab(id),
      await window.desktop.acceptTab({ token: id } as Parameters<
        typeof window.desktop.acceptTab
      >[0]),
    ],
    id,
  );
  expect(attacks.map((v) => v.ok)).toEqual([false, false, false, false]);
  await target.locator('.cm-content').focus();
  await shortcut(target, 'z');
  await expect(activeTab(target)).toHaveAttribute('data-dirty', 'false');
  expect((await editorSnapshot(target)).source).toBe('# 文章\n\n正文\n末行');
  await shortcut(target, 'Shift+Z');
  await shortcut(target, 's');
  await expect(activeTab(target)).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(file, 'utf8')).toBe(raw + '改动');
  await writeFile(file, 'external');
  await expect.poll(async () => (await editorSnapshot(target)).source).toBe('external');
  const third = await detach(target, true);
  await expect(target.getByRole('tab')).toHaveCount(0);
  await expect(activeTab(third)).toHaveAttribute('data-document-id', id);
  await expect(activeTab(third)).toHaveAttribute('data-dirty', 'false');
  expect((await editorSnapshot(third)).source).toBe('external');
  await shortcut(third, 'z');
  await expect(activeTab(third)).toHaveAttribute('data-dirty', 'true');
  expect((await editorSnapshot(third)).source).toBe(before.source);
});

test('closing the destination during launch restores the source and keeps the original owner writable', async ({
  editor,
}) => {
  const { page, app, directory } = editor;
  const file = join(directory, 'cancel.md');
  await selectAllAndType(page, '未保存的原文');
  const before = await editorSnapshot(page);
  await app.evaluate(({ app }) => {
    app.once('browser-window-created', (_event, window) => {
      setImmediate(() => {
        if (!window.isDestroyed()) window.destroy();
      });
    });
  });
  await page.locator('.tab-detach').click();
  await expect(page.getByRole('alert')).toContainText('保留原标签');
  await expect(activeTab(page)).toHaveAttribute('aria-busy', 'false');
  expect(await editorSnapshot(page)).toEqual(before);
  await setDialogs(app, { savePath: file });
  await page.locator('.cm-content').focus();
  await page.keyboard.insertText('!');
  await shortcut(page, 's');
  await expect(activeTab(page)).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(file, 'utf8')).toBe(before.source + '!');
});
