import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, shortcut } from './electron-helpers';
test.use({ trace: 'off' });
test('edit menu navigates and selects a word, a line and the whole document', async ({
  editor: { app, page },
}) => {
  await selectAllAndType(page, 'one two\nnext');
  for (const [label, anchor, head] of [
    ['跳转到文首', 0, 0],
    ['选中当前词', 0, 3],
    ['选中当前行', 0, 8],
    ['跳转到文末', 12, 12],
    ['全选', 0, 12],
  ] as const) {
    await page.bringToFront();
    await expect
      .poll(() => app.evaluate(({ BrowserWindow }) => Boolean(BrowserWindow.getFocusedWindow())))
      .toBe(true);
    await app.evaluate(({ Menu, BrowserWindow }, label) => {
      const item = Menu.getApplicationMenu()
        ?.items.find((t) => t.label === '编辑')
        ?.submenu?.items.find((i) => i.label === label);
      if (!item) throw Error(label);
      Reflect.apply(item.click, item, [item, BrowserWindow.getFocusedWindow(), {}]);
    }, label);
    await expect
      .poll(async () => (await editorSnapshot(page)).ranges[0], { message: label })
      .toMatchObject({ anchor, head });
  }
});
test('smallest window retains toolbar, status controls and reading area in both themes', async ({
  editor: { app, page },
}, info) => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 480));
  await selectAllAndType(page, '# Typilex\n\n一页笔记，留一点空白。');
  await shortcut(page, 'Home');
  await shortcut(page, 'Shift+F');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.getByRole('button', { name: '视图设置' })).toBeInViewport();
    await expect(page.getByLabel('文档缩放')).toBeInViewport();
    await expect(page.locator('.cm-content')).toBeInViewport();
    await page.screenshot({ path: info.outputPath(colorScheme + '-small.png') });
    const clipped = await page
      .locator('.statusbar button,.statusbar select')
      .evaluateAll((elements) =>
        elements
          .filter((e) => {
            const b = e.getBoundingClientRect();
            return b.width && (b.left < 0 || b.right > innerWidth);
          })
          .map((e) => e.outerHTML.slice(0, 90)),
      );
    expect(clipped).toEqual([]);
  }
});
test('window controls only affect the trusted window and document zoom preserves text', async ({
  editor: { app, page },
}) => {
  const zoom = page.getByRole('combobox', { name: '文档缩放' });
  await selectAllAndType(page, 'abc');
  await shortcut(page, 'Shift+Equal');
  await expect(zoom).toHaveValue('110');
  await expect(page.locator('.cm-editor')).toHaveCSS('font-size', '17.6px');
  await shortcut(page, 'Shift+Minus');
  await expect(zoom).toHaveValue('100');
  await zoom.selectOption('130');
  await page.locator('.cm-content').focus();
  await shortcut(page, 'Shift+Digit0');
  await expect(zoom).toHaveValue('100');
  await page.locator('.cm-scroller').hover();
  await page.keyboard.down('Control');
  try {
    await page.mouse.wheel(0, -120);
  } finally {
    await page.keyboard.up('Control');
  }
  await expect(zoom).toHaveValue('110');
  const pinned = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isAlwaysOnTop());
  const full = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen());
  for (const value of [true, false]) {
    await page.getByRole('button', { name: '视图设置' }).click();
    await page.getByRole('button', { name: '窗口置顶' }).click();
    await expect.poll(pinned).toBe(value);
  }
  for (const value of [true, false]) {
    await page.keyboard.press('F11');
    await expect.poll(full).toBe(value);
  }
  expect((await editorSnapshot(page)).source).toBe('abc');
  expect(
    await page.evaluate(async () => (await window.desktop.toggleWindow('unknown' as 'pin')).ok),
  ).toBe(false);
});
test('clear format preserves links, literal code blocks and content and is undoable', async ({
  editor: { page },
}) => {
  const text = '**bold** *italic* <u>under</u> ~~deleted~~ [link](url)\n\n~~~\n**raw**\n~~~';
  await selectAllAndType(page, text);
  await shortcut(page, 'a');
  await shortcut(page, 'Backslash');
  await expect
    .poll(async () => (await editorSnapshot(page)).source)
    .toBe('bold italic under deleted [link](url)\n\n~~~\n**raw**\n~~~');
  await shortcut(page, 'z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(text);
});
