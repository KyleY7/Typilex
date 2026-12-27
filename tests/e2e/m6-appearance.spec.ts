import { test, expect, editorSnapshot } from './m2-editor-fixture';
import {
  selectAllAndType,
  shortcut,
  setDialogs,
  temporaryRoot,
  removeRunDirectory,
} from './electron-helpers';
import { launchNativeEditor } from './native-electron';
import { writeFile, unlink, readFile, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
test.use({ trace: 'off' });
test('day and night themes, four fonts, hot reload and fallback preserve undo and source', async ({
  editor,
}, info) => {
  const { app, page } = editor;
  const dir = await app.evaluate(({ app }) => app.getPath('userData'));
  const file = join(dir, 'themes', 'Lake.css');
  const source =
    '# Typilex\n\n> Quote\n\nThis is **Markdown** with ' +
    String.fromCharCode(96) +
    'code' +
    String.fromCharCode(96) +
    '\n\nend';
  await selectAllAndType(page, source);
  await page.keyboard.press('ControlOrMeta+Shift+ArrowLeft');
  const before = await editorSnapshot(page);
  const host = await page.locator('.cm-content').elementHandle();
  await writeFile(file, ':root{--paper:#eeeeff;--ink:#173143} h1{color:#123456}');
  const dialog = page.getByRole('dialog', { name: '主题与字体' });
  const open = () => page.getByRole('button', { name: '主题与字体', exact: true }).click();
  await open();
  await dialog.getByLabel('外观模式').selectOption('light');
  await dialog.getByLabel('白天主题').selectOption('mist');
  await dialog.getByLabel('夜间主题').selectOption('voyage');
  for (const [label, font] of [
    ['标准字体', 'Arial'],
    ['衬线字体', 'Georgia'],
    ['无衬线字体', 'Calibri'],
    ['等宽字体', 'Consolas'],
  ] as const)
    await dialog.getByLabel(label, { exact: true }).fill(font);
  await dialog.getByLabel('正文字号', { exact: false }).fill('19');
  await dialog.getByLabel('正文宽度', { exact: false }).fill('680');
  await page.screenshot({ path: info.outputPath('themes.png') });
  await dialog.getByText('应用', { exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-palette', 'mist');
  await expect(page.locator('.cm-editor')).toHaveCSS('font-size', '19px');
  await expect(page.locator('.cm-scroller')).toHaveCSS('font-family', /Arial/);
  await expect(page.locator('.cm-md-block h1')).toHaveCSS('font-family', /Calibri/);
  await expect(page.locator('.cm-md-code')).toHaveCSS('font-family', /Consolas/);
  await expect(page.locator('.cm-md-block blockquote')).toHaveCSS('font-family', /Georgia/);
  await page.getByRole('button', { name: '夜间', exact: true }).click();
  await expect(root).toHaveAttribute('data-palette', 'voyage');
  await page.screenshot({ path: info.outputPath('voyage.png') });
  const savePath = info.outputPath('voyage.html');
  await setDialogs(app, { savePath });
  await app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()!
      .items.flatMap((i) => i.submenu?.items ?? [])
      .find((i) => i.label === '导出 HTML（当前主题）…')!
      .click(),
  );
  await expect.poll(() => readFile(savePath, 'utf8').catch(() => '')).toContain('</html>');
  const output = await readFile(savePath, 'utf8');
  for (const value of [
    '#111a25',
    '#e2ebf3',
    '680px',
    '19px',
    '"Arial"',
    '"Calibri"',
    '"Georgia"',
    '"Consolas"',
  ])
    expect(output).toContain(value);
  for (const id of ['press', 'user:Lake.css']) {
    await open();
    await dialog.getByLabel('外观模式').selectOption('light');
    await dialog.getByLabel('白天主题').selectOption(id);
    await dialog.getByText('应用', { exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(root).toHaveAttribute('data-palette', id);
  }
  await expect(root).toHaveCSS('background-color', 'rgb(238, 238, 255)');
  await page.evaluate(() => document.dispatchEvent(new CompositionEvent('compositionstart')));
  await writeFile(file, ':root{--paper:#effffe}');
  await page.evaluate(() => window.desktop.themeFolder(false));
  await page.waitForTimeout(450);
  await expect(root).toHaveCSS('background-color', 'rgb(238, 238, 255)');
  await page.evaluate(() => document.dispatchEvent(new CompositionEvent('compositionend')));
  await expect(root).toHaveCSS('background-color', 'rgb(239, 255, 254)');
  await writeFile(file, '@import "file:///blocked";');
  await expect(page.locator('.appearance-label')).toContainText('⚠');
  await expect(root).toHaveCSS('background-color', 'rgb(239, 255, 254)');
  await unlink(file);
  await expect(root).toHaveAttribute('data-palette', 'paper');
  expect(await host!.evaluate((node) => node.isConnected)).toBe(true);
  expect(await editorSnapshot(page)).toEqual(before);
  expect(await readFile(join(dir, 'config.json5'), 'utf8')).toContain('user:Lake.css');
  await page.locator('.cm-content').focus();
  await shortcut(page, 'z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('');
});
test('native restart restores separate theme choices and typography', async () => {
  test.setTimeout(90000);
  const directory = await mkdtemp(join(temporaryRoot, 'theme-profile-'));
  const profile = join(directory, 'profile');
  let running: Awaited<ReturnType<typeof launchNativeEditor>> | undefined;
  try {
    running = await launchNativeEditor({ profile });
    const page = running.page;
    await page.locator('.appearance-label').click();
    const dialog = page.locator('.theme-dialog');
    await dialog.getByLabel('外观模式').selectOption('light');
    await dialog.getByLabel('白天主题').selectOption('press');
    await dialog.getByLabel('夜间主题').selectOption('voyage');
    await dialog.getByLabel('标准字体').fill('Arial');
    await dialog.getByLabel('正文宽度').fill('640');
    await dialog.getByText('应用', { exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await running.close();
    running = await launchNativeEditor({ profile });
    const next = running.page;
    await expect(next.locator('html')).toHaveAttribute('data-palette', 'press');
    await expect(next.locator('.cm-scroller')).toHaveCSS('font-family', /Arial/);
    expect(
      await next.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--reading-width'),
      ),
    ).toBe('640px');
    await next.getByRole('button', { name: '夜间', exact: true }).click();
    await expect(next.locator('html')).toHaveAttribute('data-palette', 'voyage');
  } finally {
    await running?.close();
    await removeRunDirectory(directory);
  }
});
