import { test, expect, editorSnapshot } from './m2-editor-fixture';
import {
  selectAllAndType,
  shortcut,
  setDialogs,
  expectDirty,
  dialogCount,
  temporaryRoot,
  removeRunDirectory,
} from './electron-helpers';
import { launchNativeEditor } from './native-electron';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test.use({ trace: 'off' });

test('manual and system appearance preserve the editor, selection, undo and exact file bytes', async ({
  editor,
}, info) => {
  const { app, page, directory } = editor;
  // CDP may inherit Playwright's default light color emulation. Observe the
  // native application's preference instead of the automation context default.
  await page.emulateMedia({ colorScheme: null });
  const bytes = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('# 写作，一页之间\r\n\r\n**专注文字**，保留每一个想法。\n\n- [ ] 记录\r\n\nend'),
  ]);
  const file = join(directory, '写作笔记.md'),
    copy = join(directory, 'copy.md');
  await writeFile(file, bytes);
  await setDialogs(app, { openPaths: [file], savePath: copy });
  await shortcut(page, 'o');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('写作笔记.md');
  await shortcut(page, 'End');
  await page.keyboard.insertText('!');
  await page.keyboard.press('Shift+ArrowLeft');
  const before = await editorSnapshot(page);
  const content = await page.locator('.cm-content').elementHandle();
  if (!content) throw new Error('Editor is missing');
  const revision = await page.getByRole('tab', { selected: true }).getAttribute('data-revision');
  for (const [label, theme] of [
    ['白天', 'light'],
    ['夜间', 'dark'],
  ] as const) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.locator('.cm-panels')).toHaveCSS(
      'background-color',
      theme === 'dark' ? 'rgb(32, 32, 32)' : 'rgb(244, 241, 235)',
    );
    await expect(page.getByRole('button', { name: label, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(await editorSnapshot(page)).toEqual(before);
    expect(
      await content.evaluate(
        (element) => element.isConnected && element === document.querySelector('.cm-content'),
      ),
    ).toBe(true);
    await expect(page.getByRole('tab', { selected: true })).toHaveAttribute(
      'data-revision',
      revision!,
    );
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.getBackgroundColor().toLowerCase(),
      ),
    ).toBe(theme === 'dark' ? '#141413' : '#fbf9f4');
    await page.screenshot({ path: info.outputPath(`appearance-${theme}.png`) });
  }
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'light';
  });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: '跟随系统', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'dark';
  });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await editorSnapshot(page)).toEqual(before);
  await page.locator('.cm-content').focus();
  await shortcut(page, 'z');
  expect((await editorSnapshot(page)).source).toBe(before.source.slice(0, -1));
  await expectDirty(page, false);
  await shortcut(page, 'Shift+z');
  expect((await editorSnapshot(page)).source).toBe(before.source);
  await shortcut(page, 'z');
  await shortcut(page, 'Shift+S');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('copy.md');
  await info.attach('appearance-save-bytes', {
    body: JSON.stringify({
      expected: bytes.toString('hex'),
      actual: (await readFile(copy)).toString('hex'),
    }),
    contentType: 'application/json',
  });
  await expect
    .poll(async () => (await readFile(copy).catch(() => Buffer.alloc(0))).equals(bytes))
    .toBe(true);
  expect(await readFile(file)).toEqual(bytes);
  const invalid = await page.evaluate(() =>
    window.desktop.setWindowAppearance('invalid' as 'light'),
  );
  expect(invalid).toMatchObject({ ok: false, error: { code: 'INVALID_APPEARANCE' } });
  await content.dispose();
});

test('integrated chrome reserves caption controls, retains menu and dirty-close confirmation at minimum size', async ({
  editor,
}) => {
  const { app, page } = editor;
  await expect(page.locator('.brand strong')).toHaveText('Typilex');
  await expect(page).toHaveTitle(/ — Typilex$/);
  expect(await app.evaluate(({ app }) => app.getName())).toBe('Typilex');
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.setSize(760, 480);
  });
  const toolbar = page.locator('.workspace-toolbar');
  await expect(toolbar).toHaveCSS('-webkit-app-region', 'drag');
  await expect(page.getByRole('button', { name: '新建', exact: true })).toHaveCSS(
    '-webkit-app-region',
    'no-drag',
  );
  const geometry = await page.evaluate(() => {
    const bounds = document.querySelector('.source-badge')!.getBoundingClientRect();
    return {
      right: bounds.right,
      width: innerWidth,
      overlay: (navigator as Navigator & { windowControlsOverlay?: { visible: boolean } })
        .windowControlsOverlay?.visible,
    };
  });
  expect(geometry.right).toBeLessThanOrEqual(geometry.width - 138);
  expect(geometry.overlay).toBe(true);
  expect(
    await app.evaluate(({ BrowserWindow, Menu }) => ({
      menu: !!Menu.getApplicationMenu(),
      menuVisible: BrowserWindow.getAllWindows()[0]!.isMenuBarVisible(),
    })),
  ).toEqual({ menu: true, menuVisible: false });
  await selectAllAndType(page, 'Unsaved close remains protected');
  await setDialogs(app, { closeChoice: 'cancel' });
  const count = await dialogCount(app, 'close');
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.close();
  });
  await expect.poll(() => dialogCount(app, 'close')).toBe(count + 1);
  await expectDirty(page, true);
  await expect(page.locator('.cm-content')).toContainText('Unsaved close remains protected');
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.maximize();
  });
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isMaximized()),
    )
    .toBe(true);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.unmaximize();
  });
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isMaximized()),
    )
    .toBe(false);
});

test('appearance choice persists across a real native application restart', async () => {
  test.setTimeout(120_000);
  const directory = await mkdtemp(join(temporaryRoot, 'appearance-profile-'));
  let running: Awaited<ReturnType<typeof launchNativeEditor>> | undefined;
  try {
    for (const choice of ['夜间', '白天', '跟随系统'] as const) {
      running = await launchNativeEditor({ profile: join(directory, 'profile') });
      await running.page.getByRole('button', { name: choice, exact: true }).click();
      await running.close();
      running = await launchNativeEditor({ profile: join(directory, 'profile') });
      await expect(running.page.getByRole('button', { name: choice, exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(running.page.locator('html')).toHaveAttribute(
        'data-appearance',
        choice === '夜间' ? 'dark' : choice === '白天' ? 'light' : 'system',
      );
      await running.close();
      running = undefined;
    }
  } finally {
    await running?.close();
    await removeRunDirectory(directory);
  }
});

test('night appearance keeps code, math, tables, callouts and local diagrams readable without changing source', async ({
  editor,
}, info) => {
  const { page } = editor;
  const source =
    '# Typilex\n\n清晰的结构，专注的表达。\n\n```python\ndef write():\n    return "Typilex"\n```\n\n$x^2+1$\n\n| 模式 | 外观 |\n| - | - |\n| 白天 | 白 |\n| 夜间 | 黑 |\n\n> [!NOTE]\n> 记录每一个想法。\n\n```mermaid\nflowchart LR\nA[想法] --> B[文字]\n```\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(1);
  await expect(page.locator('.cm-math[data-math-status="ready"]')).toHaveCount(1);
  await page.getByRole('button', { name: '夜间', exact: true }).click();
  await expect(page.locator('.cm-diagram-content > svg')).toHaveCSS(
    'filter',
    'invert(0.88) hue-rotate(180deg)',
  );
  await expect(page.locator('.cm-md-table th').first()).toHaveCSS(
    'background-color',
    'rgb(32, 32, 32)',
  );
  await expect(page.locator('.cm-md-callout')).toHaveCSS('color', 'rgb(251, 249, 244)');
  await expect(
    page
      .locator('.cm-code-line')
      .filter({ hasText: 'def write():' })
      .locator('span')
      .filter({ hasText: /^def$/ }),
  ).toHaveCSS('color', 'rgb(214, 162, 223)');
  expect((await editorSnapshot(page)).source).toBe(source);
  await page.screenshot({ path: info.outputPath('typilex-night-rich-preview.png') });
});
