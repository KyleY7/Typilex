import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { protectClipboard } from './clipboard-guardian';
test.use({ trace: 'off' });
import { selectAllAndType, type RunningEditor } from './electron-helpers';

async function menu(editor: RunningEditor, label: string) {
  await editor.page.bringToFront();
  await expect
    .poll(() =>
      editor.app.evaluate(({ BrowserWindow }) => {
        const target = BrowserWindow.getAllWindows().find((w) =>
          w.webContents.getURL().startsWith('myeditor://app/w/'),
        );
        if (!target) return false;
        if (!target.isFocused()) target.focus();
        return target.isFocused();
      }),
    )
    .toBe(true);
  await editor.app.evaluate(({ Menu }, name) => {
    const found = Menu.getApplicationMenu()
      ?.items.flatMap((item) => item.submenu?.items ?? [])
      .find((item) => item.label === name);
    if (!found) throw Error(name);
    found.click();
  }, label);
}
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
test('rich and plain clipboard, explicit formats, Markdown round trip, read-only', async ({
  editor,
}) => {
  const { page } = editor;
  const clipboard = await protectClipboard();
  const source = '# 标题\n\n- **项目**\n\n| A | B |\n| --- | --- |\n| $x$ | 2 |';
  try {
    await clipboard.seed();
    await selectAllAndType(page, source);
    await page.keyboard.press(mod + '+a');
    await page.keyboard.press(mod + '+c');
    await expect
      .poll(async () => (await clipboard.readText()).replaceAll('\r\n', '\n'))
      .toBe(source);
    const html = await clipboard.readHtml();
    for (const expected of ['<h1', '<li', '<strong>项目</strong>', '<table', '$x$'])
      expect(html).toContain(expected);
    await page.keyboard.press(mod + '+v');
    await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source);
    await page.keyboard.press(mod + '+a');
    await menu(editor, '复制为 HTML');
    await expect.poll(() => clipboard.readText()).toContain('<table');
    await menu(editor, '复制为 Markdown');
    await expect.poll(() => clipboard.readText()).toContain('# 标题');
    expect(await clipboard.readHtml()).toBe('');
    await menu(editor, '只读模式');
    await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'false');
    await page.keyboard.press(mod + '+c');
    await expect.poll(() => clipboard.readHtml()).toContain('<table');
    expect((await editorSnapshot(page)).source).toBe(source);
  } finally {
    await clipboard.restore();
  }
});
test('copy failures and empty lines are reported without changing the selection', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, '# Hello\n');
  await page
    .locator('.cm-content')
    .evaluate((element) =>
      element.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true })),
    );
  await expect(page.locator('.notice')).toContainText('当前行为空');
  await page.keyboard.press(mod + '+a');
  const before = await editorSnapshot(page);
  await page
    .locator('.cm-content')
    .evaluate((element) =>
      element.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true })),
    );
  await expect(page.locator('.notice')).toContainText('复制失败');
  expect(await editorSnapshot(page)).toEqual(before);
});
test('current line, preference, explicit override and TSV bypass', async ({ editor }) => {
  const { page } = editor;
  const clipboard = await protectClipboard();
  try {
    await clipboard.seed();
    await selectAllAndType(page, 'first\n**last**');
    await menu(editor, '切换默认复制格式');
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('typilex.copy')))
      .toBe('copyMarkdown');
    await page.keyboard.press(mod + '+c');
    await expect.poll(() => clipboard.readText()).toBe('**last**');
    expect(await clipboard.readHtml()).toBe('');
    await menu(editor, '复制为富文本');
    await expect.poll(() => clipboard.readHtml()).toContain('<strong>last</strong>');
    await clipboard.write('A\tB\n1\t2');
    await page.keyboard.press(mod + '+a');
    await menu(editor, '粘贴为纯文本');
    await expect.poll(async () => (await editorSnapshot(page)).source).toBe('A\tB\n1\t2');
  } finally {
    await clipboard.restore();
  }
});
