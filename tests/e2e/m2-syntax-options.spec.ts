import { test, expect, editorSnapshot, openEditingTools } from './m2-editor-fixture';
import { afterVisibleFrame, selectAllAndType, shortcut, setDialogs } from './electron-helpers';
import { protectClipboard } from './clipboard-guardian';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { EditorView } from '@codemirror/view';
test.use({ trace: 'off' });
test.beforeEach(openEditingTools);
const source = (page: Page) => editorSnapshot(page).then((snapshot) => snapshot.source);
async function features(page: Page, values: Record<string, boolean>) {
  const pane = page.locator('.cm-syntax-options');
  if (!(await page.getByRole('group', { name: 'Markdown 语法选项', exact: true }).isVisible()))
    await pane.locator('summary').click();
  for (const [name, checked] of Object.entries(values))
    await pane.getByRole('checkbox', { name, exact: true }).setChecked(checked);
  await pane.locator('summary').click();
  await page.locator('.cm-content').focus();
  await afterVisibleFrame(page);
}

test('inline syntax switches remove their interpretation, preserve explicit links, and restore the same source', async ({
  editor,
}) => {
  const { page } = editor,
    original =
      '==hi== H~2~O x^2^ ~~old~~ :smile: <kbd>Ctrl</kbd> https://example.test <https://angle.test> [keep](/path)\n\nend';
  await selectAllAndType(page, original);
  const before = await editorSnapshot(page);
  const styles = ['highlight', 'subscript', 'superscript', 'strike', 'inline-emoji', 'keyboard'];
  for (const style of styles) await expect(page.locator('.cm-md-' + style)).toHaveCount(1);
  const settings = {
    高亮: false,
    下标: false,
    上标: false,
    删除线: false,
    'Emoji 语法': false,
    'HTML 行内样式与块': false,
    自动链接: false,
  };
  await features(page, settings);
  for (const style of styles) await expect(page.locator('.cm-md-' + style)).toHaveCount(0);
  await expect(page.locator('[data-preview-href="/path"]')).toHaveCount(1);
  await expect(page.locator('[data-preview-href="https://example.test"]')).toHaveCount(0);
  await expect(page.locator('[data-preview-href="https://angle.test"]')).toHaveCount(0);
  expect(await editorSnapshot(page)).toEqual(before);
  await features(page, Object.fromEntries(Object.keys(settings).map((key) => [key, true])));
  for (const style of styles) await expect(page.locator('.cm-md-' + style)).toHaveCount(1);
  expect(await source(page)).toBe(original);
});

test('table and task switches remove structural controls and re-enable them without changing checked source', async ({
  editor,
}) => {
  const { page } = editor,
    original = '- [x] done\n\n| A | B |\n| - | - |\n| a | b |\n\nend';
  await selectAllAndType(page, original);
  await expect(page.locator('.cm-md-table')).toHaveCount(1);
  await expect(page.locator('.cm-md-task-checkbox')).toHaveCount(1);
  await features(page, { 表格: false, 任务列表: false });
  await expect(page.locator('.cm-md-table')).toHaveCount(0);
  await expect(page.locator('.cm-md-task-checkbox')).toHaveCount(0);
  expect(await source(page)).toBe(original);
  await features(page, { 表格: true, 任务列表: true });
  await expect(page.locator('.cm-md-table')).toHaveCount(1);
  await expect(page.locator('.cm-md-task-checkbox')).toBeChecked();
});

test('metadata and directory switches rebuild their cards while preserving headings and original delimiters', async ({
  editor,
}) => {
  const { page } = editor,
    original = '---\ntitle: Hello\n---\n\n[TOC]\n\n# Heading\n\nend';
  await selectAllAndType(page, original);
  await expect(page.locator('.cm-md-block-metadata')).toHaveCount(1);
  await expect(page.locator('.cm-md-block-toc')).toHaveCount(1);
  await features(page, { 'YAML 元数据': false, 目录: false, 分隔线: false });
  await expect(page.locator('.cm-md-block-metadata')).toHaveCount(0);
  await expect(page.locator('.cm-md-block-toc')).toHaveCount(0);
  expect(await source(page)).toBe(original);
  await features(page, { 'YAML 元数据': true, 目录: true, 分隔线: true });
  await expect(page.locator('.cm-md-block-metadata')).toHaveCount(1);
  await expect(page.locator('.cm-md-block-toc')).toHaveCount(1);
});

test('reference and footnote switches invalidate already visible remote targets and restore them exactly', async ({
  editor,
}) => {
  const { page } = editor,
    original = '[ref][r] text[^n]\n\n[r]: /path\n\n[^n]: note\n\nend';
  await selectAllAndType(page, original);
  await expect(page.locator('[data-preview-href="/path"]')).toHaveCount(1);
  await expect(page.locator('.cm-md-footnote-reference')).toHaveCount(1);
  await features(page, { 引用链接: false, 脚注: false });
  await expect(page.locator('[data-preview-href="/path"]')).toHaveCount(0);
  await expect(page.locator('.cm-md-footnote-reference')).toHaveCount(0);
  await features(page, { 引用链接: true, 脚注: true });
  await expect(page.locator('[data-preview-href="/path"]')).toHaveCount(1);
  await expect(page.locator('.cm-md-footnote-reference')).toHaveCount(1);
  expect(await source(page)).toBe(original);
});

test('inline and block math switches remove asynchronous previews and restore both engines source', async ({
  editor,
}) => {
  const { page } = editor,
    original = '$a^2$\n\n$$\nx^2\n$$\n\nend';
  await selectAllAndType(page, original);
  await expect(page.locator('.cm-math[data-math-status="ready"]')).toHaveCount(2);
  await features(page, { 行内公式: false, 块公式: false });
  await expect(page.locator('.cm-math')).toHaveCount(0);
  await features(page, { 行内公式: true, 块公式: true });
  await expect(page.locator('.cm-math[data-math-status="ready"]')).toHaveCount(2);
  expect(await source(page)).toBe(original);
});

test('diagram, fenced-code and callout choices preserve readable source and can be independently restored', async ({
  editor,
}) => {
  const { page } = editor,
    original = '> [!TIP]\n> body\n\n```mermaid\nflowchart TD\nA-->B\n```\n\nend';
  await selectAllAndType(page, original);
  await expect(page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(1);
  await expect(page.locator('[data-callout-type="TIP"]').first()).toBeVisible();
  await features(page, { 'Mermaid 与 ZenUML': false, 提示块: false });
  await expect(page.locator('.cm-diagram')).toHaveCount(0);
  await expect(page.locator('[data-callout-type]')).toHaveCount(0);
  await expect(page.locator('.cm-code-line').filter({ hasText: 'flowchart TD' })).toHaveCount(1);
  await features(page, { 围栏代码: false });
  await expect(page.locator('.cm-code-line')).toHaveCount(0);
  await features(page, { 围栏代码: true, 'Mermaid 与 ZenUML': true, 提示块: true });
  await expect(page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(1);
  await expect(page.locator('[data-callout-type="TIP"]').first()).toBeVisible();
  expect(await source(page)).toBe(original);
});

test('preferences retain per-tab identity, code highlighting changes preserve them, and no document undo step is added', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, '==text==\n\nend');
  const before = await editorSnapshot(page);
  await features(page, { 高亮: false });
  const oldControl = await page
    .locator('.cm-syntax-options input[aria-label="高亮"]')
    .elementHandle();
  await page.getByRole('checkbox', { name: '代码高亮', exact: true }).uncheck();
  await page.getByRole('checkbox', { name: '代码高亮', exact: true }).check();
  await expect(page.locator('.cm-md-highlight')).toHaveCount(0);
  expect(await editorSnapshot(page)).toEqual(before);
  await shortcut(page, 'N');
  await page.locator('.cm-syntax-options summary').click();
  await expect(page.getByRole('checkbox', { name: '高亮', exact: true })).toBeChecked();
  await oldControl!.evaluate((node) => {
    (node as HTMLInputElement).checked = true;
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByRole('checkbox', { name: '高亮', exact: true })).toBeChecked();
  await page.locator('.cm-input-options summary').click();
  await expect(page.getByRole('group', { name: 'Markdown 语法选项', exact: true })).toBeHidden();
  await page.getByRole('tab').first().click();
  await page.locator('.cm-syntax-options summary').click();
  await expect(page.getByRole('checkbox', { name: '高亮', exact: true })).not.toBeChecked();
  await page.locator('.cm-syntax-options summary').click();
  await page.locator('.cm-content').focus();
  await shortcut(page, 'Z');
  expect(await source(page)).toBe('');
});

test('disabled tables leave real native TSV paste as literal text with a single undo', async ({
  editor,
}) => {
  const { page } = editor,
    clipboard = await protectClipboard();
  try {
    await features(page, { 表格: false });
    await clipboard.write('name\tvalue\r\n甲\t乙');
    await shortcut(page, 'V');
    await expect.poll(() => source(page)).toBe('name\tvalue\n甲\t乙');
    await expect(page.locator('.cm-md-table')).toHaveCount(0);
    await shortcut(page, 'Z');
    expect(await source(page)).toBe('');
  } finally {
    await clipboard.restore();
  }
});

test('synthetic composition disables live and retained syntax controls without changing the composing text', async ({
  editor,
}) => {
  const { page } = editor,
    original = '==text==\n\nend';
  await selectAllAndType(page, original);
  await page.locator('.cm-syntax-options summary').click();
  const control = page.getByRole('checkbox', { name: '高亮', exact: true }),
    old = await control.elementHandle();
  await page.locator('.cm-syntax-options summary').click();
  await page.locator('.cm-content').focus();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
    await expect.poll(() => source(page)).toBe(original + '中');
    expect(await old!.evaluate((node) => (node as HTMLInputElement).disabled)).toBe(true);
    await old!.evaluate((node) => {
      (node as HTMLInputElement).checked = false;
      node.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(await old!.evaluate((node) => (node as HTMLInputElement).checked)).toBe(true);
    await expect(page.locator('.cm-md-highlight')).toHaveCount(1);
    await cdp.send('Input.insertText', { text: '中' });
    await expect.poll(() => source(page)).toBe(original + '中');
    await features(page, { 高亮: false });
    await expect(page.locator('.cm-md-highlight')).toHaveCount(0);
    await test.info().attach('syntax-composition-scope', {
      body: JSON.stringify({ nativeOsImeAcceptance: false, retainedControlRejected: true }),
      contentType: 'application/json',
    });
  } finally {
    await cdp.detach();
  }
});

test('disabling Emoji removes active suggestions and prevents a retained option or explicit completion from inserting one', async ({
  editor,
}) => {
  const { page } = editor;
  await page.locator('.cm-content').focus();
  await page.keyboard.type(':smi');
  const option = page.getByRole('option').filter({ hasText: ':smile:' });
  await expect(option).toBeVisible();
  const old = await option.elementHandle();
  await features(page, { 'Emoji 语法': false });
  await old!.evaluate((node) =>
    node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })),
  );
  expect(await source(page)).toBe(':smi');
  await shortcut(page, 'Space');
  await expect(page.locator('.cm-tooltip-autocomplete [role="option"]')).toHaveCount(0);
});

test('syntax changes and source mode preserve original BOM and mixed line endings byte for byte on Save As', async ({
  editor,
}) => {
  const { page } = editor,
    input = join(editor.directory, 'syntax.md'),
    output = join(editor.directory, 'syntax-copy.md'),
    bytes = Buffer.from('\uFEFF==hi== :smile:\r\n\r\n$a$\n\nend', 'utf8');
  await writeFile(input, bytes);
  await setDialogs(editor.app, { openPaths: [input], savePath: output });
  await shortcut(page, 'O');
  await expect(page.getByRole('tab', { selected: true })).toContainText('syntax.md');
  await features(page, { 高亮: false, 'Emoji 语法': false, 行内公式: false });
  await shortcut(page, '/');
  await shortcut(page, 'Shift+S');
  await expect.poll(async () => readFile(output).catch(() => null)).toEqual(bytes);
});

test('syntax changes anchor the currently visible source glyph in a 100k wrapped document', async ({
  editor,
}) => {
  const { page } = editor,
    original =
      Array.from(
        { length: 200 },
        (_, index) => `P${index} ==highlight== :smile: ` + 'body words '.repeat(80),
      ).join('\n\n') + '\n\nend';
  expect(original.length).toBeGreaterThan(100000);
  await selectAllAndType(page, original);
  await page.locator('.cm-scroller').evaluate((scroller) => {
    scroller.scrollTop = scroller.scrollHeight * 0.5;
  });
  const emoji = page.locator('.cm-content .cm-md-inline-emoji');
  await expect(emoji.first()).toBeAttached();
  await afterVisibleFrame(page);
  const samples = [];
  for (const enabled of [false, true]) {
    const anchor = await page.locator('.cm-content').evaluate((element) => {
      const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }).cmTile
        ?.root?.view;
      if (!view) throw new Error('Missing view');
      const bounds = view.scrollDOM.getBoundingClientRect(),
        content = view.contentDOM.getBoundingClientRect(),
        top = bounds.top + view.scrollDOM.clientTop;
      const position = view.posAtCoords({
        x: Math.max(bounds.left + view.scrollDOM.clientLeft + 1, content.left + 1),
        y: top + 4,
      });
      const coordinates = position === null ? null : view.coordsAtPos(position, 1);
      if (position === null || !coordinates) throw new Error('Missing source glyph');
      return { position, top: coordinates.top - top };
    });
    await features(page, { 高亮: enabled, 'Emoji 语法': enabled });
    // A partial parse can still have the old line breaks and pass prematurely.
    if (enabled) await expect(emoji.first()).toBeAttached();
    else await expect(emoji).toHaveCount(0);
    let error = Infinity;
    await expect
      .poll(async () => {
        await afterVisibleFrame(page);
        error = await page.locator('.cm-content').evaluate((element, anchor) => {
          const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } })
            .cmTile?.root?.view;
          const coordinates = view?.coordsAtPos(anchor.position, 1);
          return view && coordinates
            ? Math.abs(
                coordinates.top -
                  view.scrollDOM.getBoundingClientRect().top -
                  view.scrollDOM.clientTop -
                  anchor.top,
              )
            : Infinity;
        }, anchor);
        return error;
      })
      .toBeLessThanOrEqual(2);
    samples.push({ enabled, anchor, errorPx: error });
  }
  expect(await source(page)).toBe(original);
  await test.info().attach('syntax-source-anchors', {
    body: JSON.stringify({ samples }),
    contentType: 'application/json',
  });
});
