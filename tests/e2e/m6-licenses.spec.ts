import { test, expect } from './m2-editor-fixture';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
test.use({ trace: 'off' });
test('about panel exposes lock-matched component versions and offline licenses', async ({
  editor,
}, info) => {
  const { page, app } = editor;
  await app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()!
      .items.flatMap((i) => i.submenu?.items ?? [])
      .find((i) => i.label === '关于 Typilex')!
      .click();
  });
  const dialog = page.locator('.preferences-dialog');
  await expect(dialog).toBeVisible();
  const search = dialog.getByLabel('搜索组件或许可');
  await search.fill('@codemirror/view');
  await expect(dialog.locator('.license-grid button')).toContainText('6.43.14');
  await expect(dialog.locator('pre')).toContainText('Permission is hereby granted');
  await page.screenshot({ path: info.outputPath('about.png'), scale: 'css' });
  const result = await page.evaluate(() => window.desktop.licenses());
  if (!result.ok) throw Error(result.error.message);
  const archive = result.value;
  expect(archive.lockHash).toBe(
    createHash('sha256')
      .update(await readFile('package-lock.json'))
      .digest('hex'),
  );
  expect(archive.rows.length).toBeGreaterThan(280);
  for (const row of archive.rows)
    for (const hash of row.hashes) expect(archive.texts[hash].length).toBeGreaterThan(20);
});
