import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { setDialogs, shortcut } from './electron-helpers';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
test.use({ trace: 'off' });
test('compact writing surface, themes and optional tools preserve document and selection', async ({
  editor: { app, page, directory },
}, info) => {
  const file = join(directory, '冬日手记.md');
  const text = [
    '# 冬日手记',
    '十二月的窗边，冬青长出了两片新叶。',
    '清晨的光从窗帘间穿过，落在打开的书页上。我把杯子往旁边挪了挪，在空白处写下今天的第一句话。',
    '## 留给自己的时间',
    '- [x] 读完昨日的散文',
    '- [ ] 去河岸散步，拍一张冬天的照片',
    '- [ ] 整理本周的手稿',
    '> 慢慢写，把值得记住的事情留下。',
    '',
  ].join('\n\n');
  await writeFile(file, text);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(text);
  await shortcut(page, 'End');
  await expect(page.locator('.cm-md-block h1')).toBeVisible();
  await expect(page.locator('.sidebar')).toHaveCSS('width', '184px');
  await expect(page.locator('.workspace-toolbar')).toHaveCSS('height', '49px');
  await expect(page.locator('.tab-strip')).toHaveCSS('height', '33px');
  await expect(page.locator('.brand')).toHaveCSS('-webkit-app-region', 'drag');
  const before = await editorSnapshot(page);
  const side = page.locator('.sidebar');
  const toggle = page.locator('.sidebar-toggle');
  await expect(page.locator('.brand strong')).toHaveCSS('font-size', '18px');
  await expect(page.locator('.workspace-toolbar')).toHaveText('');
  await expect(page.locator('.workspace-toolbar button[data-hint] svg')).toHaveCount(15);
  const save = page.locator('.file-actions button').nth(2);
  const hintVisibility = () => save.evaluate((el) => getComputedStyle(el, '::after').visibility);
  await expect
    .poll(async () => {
      await save.hover();
      await page.waitForTimeout(350);
      return hintVisibility();
    })
    .toBe('visible');
  await expect(save).toHaveAttribute('data-hint', /保存文档 .*S/);
  await page.screenshot({ path: info.outputPath('hover.png'), scale: 'css' });
  await toggle.click();
  await expect.poll(hintVisibility).toBe('hidden');
  await expect(side).toBeHidden();
  await expect(toggle).toHaveAccessibleName('展开侧栏');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(
    await page.locator('.main-workspace').evaluate((el) => el.getBoundingClientRect().left),
  ).toBe(0);
  await page.mouse.move(5, 405);
  await page.screenshot({ path: info.outputPath('collapsed.png'), scale: 'css' });
  await toggle.click();
  await expect(side).toBeVisible();
  await expect(toggle).toHaveAccessibleName('收起侧栏');
  expect(await editorSnapshot(page)).toEqual(before);
  const tools = page.getByRole('button', { name: '编辑工具', exact: true });
  const panel = page.locator('.cm-panels-top');
  await expect(panel).toBeHidden();
  for (const [label, name] of [
    ['白天', 'light'],
    ['夜间', 'dark'],
  ] as const) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', name);
    await page.mouse.move(5, 405);
    await page.waitForTimeout(300);
    await page.screenshot({ path: info.outputPath(name + '.png'), scale: 'css' });
  }
  await tools.click();
  await expect(panel).toBeVisible();
  await expect(page.getByRole('checkbox', { name: '公式自动编号' })).toBeVisible();
  await tools.click();
  await expect(panel).toBeHidden();
  expect(await editorSnapshot(page)).toEqual(before);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 480));
  await page.getByRole('button', { name: '视图设置' }).click();
  await page.getByRole('button', { name: '偏好设置…' }).click();
  const prefs = page.locator('.preferences-dialog');
  await prefs.getByLabel('界面语言').selectOption('en');
  await prefs.getByRole('button', { name: '应用', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.waitForTimeout(300);
  await page.screenshot({ path: info.outputPath('compact.png'), scale: 'css' });
  for (const width of [760, 920, 1240]) {
    if (width !== 760) {
      await app.evaluate(
        ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 720),
        width,
      );
    }
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeGreaterThan(width - 32);
    const bounds = await page.evaluate(() => {
      const side = document.querySelector('.sidebar')!.getBoundingClientRect();
      return {
        width: side.width,
        overflow: [
          ...document.querySelectorAll(
            '.sidebar-panels button, .appearance-switch button, .quick-open-trigger',
          ),
        ]
          .filter(
            (b) => b.getBoundingClientRect().right > side.right || b.scrollWidth > b.clientWidth,
          )
          .map((b) => b.textContent),
        right: innerWidth - document.querySelector('.source-badge')!.getBoundingClientRect().right,
      };
    });
    expect(bounds.width).toBe(width === 760 ? 160 : 184);
    expect(bounds.overflow).toEqual([]);
    if (process.platform !== 'darwin') expect(bounds.right).toBeGreaterThanOrEqual(138);
  }
  await expect(page.locator('.new-document')).toHaveAttribute('data-hint', /New.*N/);
});

test('sidebar keeps its panel and remains accessible with the file toolbar hidden', async ({
  editor: { page, app, directory },
}) => {
  const toggle = page.locator('.sidebar-toggle');
  await page.locator('.sidebar-panels button').last().click();
  await expect(page.locator('.file-browser')).toBeVisible();
  await setDialogs(app, { openPaths: [directory] });
  await page.getByRole('button', { name: '打开文件夹', exact: true }).click();
  const query = page.locator('.search-query');
  await query.fill('winter');
  await toggle.click();
  await expect(page.locator('.file-browser')).toBeHidden();
  await shortcut(page, 'Shift+F');
  await expect(page.locator('.file-browser')).toBeVisible();
  await expect(query).toHaveValue('winter');
  await expect(query).toBeFocused();
  await page.getByRole('button', { name: '视图设置' }).click();
  await page.locator('.writing-options').getByRole('button', { name: '工具栏' }).click();
  await expect(page.locator('.file-actions')).toBeHidden();
  await toggle.click();
  await expect(page.locator('.sidebar')).toBeHidden();
  await toggle.click();
  await expect(page.locator('.file-browser')).toBeVisible();
  await expect(query).toHaveValue('winter');
  await toggle.click();
  await shortcut(page, 'Shift+O');
  await expect(page.locator('.outline-panel')).toBeVisible();
});
