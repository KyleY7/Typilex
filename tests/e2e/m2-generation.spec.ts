import { test, expect, editorSnapshot, openEditingTools } from './m2-editor-fixture';
import {
  shortcut,
  selectAllAndType,
  afterVisibleFrame,
  setDialogs,
  type RunningEditor,
} from './electron-helpers';
import type { Page } from '@playwright/test';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
test.use({ trace: 'off' });
test.beforeEach(openEditingTools);
const source = (page: Page) => editorSnapshot(page).then((snapshot) => snapshot.source);
async function options(page: Page, values: Record<string, string>) {
  const pane = page.locator('.cm-syntax-options');
  if ((await pane.getAttribute('open')) === null) await pane.locator('summary').click();
  for (const [label, value] of Object.entries(values))
    await page.getByRole('combobox', { name: label, exact: true }).selectOption(value);
  await pane.locator('summary').click();
  await page.locator('.cm-content').focus();
  await afterVisibleFrame(page);
}
async function menu(editor: RunningEditor, label: string) {
  await editor.app.evaluate(({ Menu, BrowserWindow }, label) => {
    const item = Menu.getApplicationMenu()
      ?.items.find((item) => item.label === '段落')
      ?.submenu?.items.find((item) => item.label === label);
    if (!item || !item.enabled) throw new Error('Missing enabled paragraph menu item: ' + label);
    Reflect.apply(item.click, item, [item, BrowserWindow.getFocusedWindow(), {}]);
  }, label);
}
test('native paragraph menu and trusted heading shortcuts share one undoable source command', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, '中文😀');
  const items = await editor.app.evaluate(({ Menu }) =>
    Menu.getApplicationMenu()
      ?.items.find((item) => item.label === '段落')
      ?.submenu?.items.map((item) => ({ label: item.label, accelerator: item.accelerator })),
  );
  expect(items).toHaveLength(10);
  expect(items).toEqual([
    { label: '正文', accelerator: 'CmdOrCtrl+0' },
    { label: '一级标题', accelerator: 'CmdOrCtrl+1' },
    { label: '二级标题', accelerator: 'CmdOrCtrl+2' },
    { label: '三级标题', accelerator: 'CmdOrCtrl+3' },
    { label: '四级标题', accelerator: 'CmdOrCtrl+4' },
    { label: '五级标题', accelerator: 'CmdOrCtrl+5' },
    { label: '六级标题', accelerator: 'CmdOrCtrl+6' },
    { label: '无序列表', accelerator: 'CmdOrCtrl+Shift+8' },
    { label: '有序列表', accelerator: 'CmdOrCtrl+Shift+7' },
    { label: '任务列表', accelerator: 'CmdOrCtrl+Shift+9' },
  ]);
  await test.info().attach('generation-native-menu', {
    body: JSON.stringify({ items }),
    contentType: 'application/json',
  });
  await menu(editor, '一级标题');
  await expect.poll(() => source(page)).toBe('# 中文😀');
  await shortcut(page, '2');
  await expect.poll(() => source(page)).toBe('## 中文😀');
  await shortcut(page, '0');
  await expect.poll(() => source(page)).toBe('中文😀');
  await shortcut(page, 'Z');
  expect(await source(page)).toBe('## 中文😀');
  for (const level of [3, 4, 5, 6]) {
    await shortcut(page, String(level));
    expect(await source(page)).toBe('#'.repeat(level) + ' 中文😀');
  }
});
test('Setext preference generates H1/H2, H3 stays ATX, and inactive headings render the original title', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, 'title😀\n\nend');
  const original = await editorSnapshot(page);
  await options(page, { 标题生成样式: 'setext' });
  expect(await editorSnapshot(page)).toEqual(original);
  await shortcut(page, 'Home');
  await shortcut(page, '1');
  expect(await source(page)).toBe('title😀\n===\n\nend');
  await shortcut(page, 'End');
  await expect(page.locator('.cm-md-block-heading')).toHaveText('title😀');
  await shortcut(page, 'Home');
  await shortcut(page, '3');
  expect(await source(page)).toBe('### title😀\n\nend');
  await shortcut(page, 'Z');
  expect(await source(page)).toBe('title😀\n===\n\nend');
});
test('preferred bullet insertion preserves continuation text and nested children in one undo', async ({
  editor,
}) => {
  const { page } = editor,
    original = '- parent\n  continuation\n  - child\n- sibling';
  await selectAllAndType(page, original);
  await options(page, { 无序列表符号: '*' });
  await shortcut(page, 'Home');
  await page.keyboard.press('End');
  await shortcut(page, 'Shift+8');
  expect(await source(page)).toBe('* parent\n  continuation\n  - child\n- sibling');
  await shortcut(page, 'Z');
  expect(await source(page)).toBe(original);
  await shortcut(page, 'Shift+9');
  expect(await source(page)).toBe('* [ ] parent\n  continuation\n  - child\n- sibling');
  await shortcut(page, 'Z');
  expect(await source(page)).toBe(original);
  await menu(editor, '有序列表');
  expect(await source(page)).toBe('1. parent\n   continuation\n   - child\n- sibling');
  await shortcut(page, 'Z');
  expect(await source(page)).toBe(original);
});
test('heading and ordered-list shortcuts retain footnote labels and their four-column continuation base', async ({
  editor,
}) => {
  const { page } = editor,
    original = 'body[^n]\n\n[^n]: 标题😀\n    continued\n\nend';
  await selectAllAndType(page, original);
  await options(page, { 标题生成样式: 'setext' });
  await shortcut(page, 'Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await shortcut(page, '1');
  expect(await source(page)).toBe('body[^n]\n\n[^n]: 标题😀\n    continued\n    ===\n\nend');
  await shortcut(page, 'Shift+7');
  expect(await source(page)).toBe('body[^n]\n\n[^n]: 1. 标题😀\n       continued\n\nend');
  await shortcut(page, 'Z');
  await shortcut(page, 'Z');
  expect(await source(page)).toBe(original);
});
test('all-1 source generation previews increasing numbers and Enter exits an empty item', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, 'first\n\nsecond');
  await options(page, { 有序列表编号: 'one' });
  await shortcut(page, 'A');
  await menu(editor, '有序列表');
  expect(await source(page)).toBe('1. first\n\n1. second');
  await shortcut(page, 'End');
  await page.keyboard.press('Enter');
  expect(await source(page)).toBe('1. first\n\n1. second\n\n1. ');
  await page.keyboard.press('Enter');
  expect(await source(page)).toBe('1. first\n\n1. second\n\n');
  await expect(page.locator('.cm-md-block .cm-md-marker')).toHaveText(['1.', '2.']);
});
test('ordered tasks continue unchecked with the selected number policy and one undo restores exact source', async ({
  editor,
}) => {
  const { page } = editor;
  await options(page, { 有序列表编号: 'one' });
  await selectAllAndType(page, '7. [x] done');
  await page.keyboard.press('Enter');
  expect(await source(page)).toBe('7. [x] done\n1. [ ] ');
  await shortcut(page, 'Z');
  expect(await source(page)).toBe('7. [x] done');
  await shortcut(page, 'Shift+Z');
  expect(await source(page)).toBe('7. [x] done\n1. [ ] ');
  await page.keyboard.press('Enter');
  expect(await source(page)).toBe('7. [x] done\n');
});
test('reverse UTF-16 selections survive structural changes and restore with one undo', async ({
  editor,
}) => {
  const { page } = editor,
    original = '中文😀\n\n第二';
  await selectAllAndType(page, original);
  await shortcut(page, 'End');
  await shortcut(page, 'Shift+Home');
  const before = await editorSnapshot(page);
  expect(before.ranges[0]!.anchor).toBe(original.length);
  expect(before.ranges[0]!.head).toBe(0);
  await shortcut(page, '2');
  const after = await editorSnapshot(page);
  expect(after.source).toBe('## 中文😀\n\n## 第二');
  expect(after.ranges[0]!.anchor).toBeGreaterThan(after.ranges[0]!.head);
  expect(after.source.slice(after.ranges[0]!.head, after.ranges[0]!.anchor)).toMatch(
    /^中文😀[\s\S]*第二$/,
  );
  await shortcut(page, 'Z');
  expect(await editorSnapshot(page)).toEqual(before);
});
test('generation preferences stay with each tab, reject a retained old select and never add document history', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, 'original');
  await options(page, { 标题生成样式: 'setext', 无序列表符号: '*', 有序列表编号: 'one' });
  const old = await page
    .locator('.cm-syntax-options select[aria-label="标题生成样式"]')
    .elementHandle();
  await shortcut(page, 'N');
  await page.locator('.cm-syntax-options summary').click();
  await expect(page.getByRole('combobox', { name: '标题生成样式', exact: true })).toHaveValue(
    'atx',
  );
  await old!.evaluate((node) => {
    (node as HTMLSelectElement).value = 'setext';
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByRole('combobox', { name: '标题生成样式', exact: true })).toHaveValue(
    'atx',
  );
  await page.locator('.cm-syntax-options summary').click();
  await page.getByRole('tab').first().click();
  await page.locator('.cm-syntax-options summary').click();
  await expect(page.getByRole('combobox', { name: '标题生成样式', exact: true })).toHaveValue(
    'setext',
  );
  await expect(page.getByRole('combobox', { name: '无序列表符号', exact: true })).toHaveValue('*');
  await page.locator('.cm-syntax-options summary').click();
  await page.locator('.cm-content').focus();
  await shortcut(page, 'Z');
  expect(await source(page)).toBe('');
});
test('synthetic composition blocks menu edits and retained generation controls until commit', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, 'body');
  const old = await page
      .locator('.cm-syntax-options select[aria-label="标题生成样式"]')
      .elementHandle(),
    cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
    await expect.poll(() => source(page)).toBe('body中');
    await old!.evaluate((node) => {
      (node as HTMLSelectElement).value = 'setext';
      node.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(await old!.evaluate((node) => (node as HTMLSelectElement).value)).toBe('atx');
    await menu(editor, '一级标题');
    expect(await source(page)).toBe('body中');
    await cdp.send('Input.insertText', { text: '中' });
    await options(page, { 标题生成样式: 'setext' });
    await shortcut(page, '1');
    expect(await source(page)).toBe('body中\n===');
    await test.info().attach('generation-composition-scope', {
      body: JSON.stringify({
        nativeOsImeAcceptance: false,
        retainedControlRejected: true,
        menuEditBlocked: true,
      }),
      contentType: 'application/json',
    });
  } finally {
    await cdp.detach();
  }
});
test('paragraph commands preserve literal protected code and tables', async ({ editor }) => {
  const { page } = editor;
  for (const original of ['```md\ncode\n```', '| A | B |\n| - | - |\n| x | y |']) {
    await selectAllAndType(page, original);
    await shortcut(page, 'Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    await menu(editor, '一级标题');
    expect(await source(page)).toBe(original);
  }
});
test('preferences and both modes save original BOM and mixed EOL bytes without edits', async ({
  editor,
}) => {
  const { page } = editor,
    input = join(editor.directory, 'generation-input.md'),
    output = join(editor.directory, 'generation-copy.md'),
    bytes = Buffer.from('\ufeff中文😀\r\n\r\nend\n');
  await writeFile(input, bytes);
  await setDialogs(editor.app, { openPaths: [input] });
  await shortcut(page, 'O');
  await expect(page.getByRole('tab', { selected: true })).toContainText('generation-input.md');
  await options(page, { 标题生成样式: 'setext', 无序列表符号: '*', 有序列表编号: 'one' });
  await shortcut(page, '/');
  await shortcut(page, '/');
  await setDialogs(editor.app, { savePath: output });
  await shortcut(page, 'Shift+S');
  await expect.poll(async () => readFile(output).catch(() => null)).toEqual(bytes);
});
test('explicit heading edit preserves original EOL entries, uses the file default for its new underline, and undoes exactly', async ({
  editor,
}) => {
  const { page } = editor,
    input = join(editor.directory, 'generation-edit.md'),
    output = join(editor.directory, 'generation-edited.md'),
    bytes = Buffer.from('\ufeff中文😀\r\n\r\nend\n');
  await writeFile(input, bytes);
  await setDialogs(editor.app, { openPaths: [input] });
  await shortcut(page, 'O');
  await expect(page.getByRole('tab', { selected: true })).toContainText('generation-edit.md');
  await options(page, { 标题生成样式: 'setext' });
  await shortcut(page, 'Home');
  await shortcut(page, '1');
  await setDialogs(editor.app, { savePath: output });
  await shortcut(page, 'Shift+S');
  await expect
    .poll(async () => readFile(output).catch(() => null))
    .toEqual(Buffer.from('\ufeff中文😀\r\n===\r\n\r\nend\n'));
  await shortcut(page, 'Z');
  await shortcut(page, 'S');
  await expect.poll(async () => readFile(output)).toEqual(bytes);
});
test('changing the first raw number updates later visible numbers and one undo restores both', async ({
  editor,
}) => {
  const { page } = editor,
    original = '1. one\n1. two\n1. # title\n\nend';
  await selectAllAndType(page, original);
  await expect(page.locator('.cm-md-block .cm-md-marker')).toHaveText(['1.', '2.', '3.']);
  await shortcut(page, 'Home');
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.insertText('7');
  await shortcut(page, 'End');
  await expect(page.locator('.cm-md-block .cm-md-marker')).toHaveText(['7.', '8.', '9.']);
  expect(await source(page)).toBe(original.replace(/^1/, '7'));
  const editedSource = await source(page),
    changedNumbers = await page.locator('.cm-md-block .cm-md-marker').allTextContents();
  await shortcut(page, 'Z');
  await shortcut(page, 'End');
  await expect(page.locator('.cm-md-block .cm-md-marker')).toHaveText(['1.', '2.', '3.']);
  expect(await source(page)).toBe(original);
  await test.info().attach('generation-list-numbering', {
    body: JSON.stringify({
      originalSource: original,
      editedSource,
      changedNumbers,
      restoredNumbers: await page.locator('.cm-md-block .cm-md-marker').allTextContents(),
      sourceRestored: true,
    }),
    contentType: 'application/json',
  });
});
