import { test, expect, editorSnapshot, openEditingTools } from './m2-editor-fixture';
import { afterVisibleFrame, selectAllAndType, shortcut, setDialogs } from './electron-helpers';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { EditorView } from '@codemirror/view';
test.use({ trace: 'off' });
test.beforeEach(openEditingTools);
async function mode(page: Page, value: 'off' | 'input' | 'render') {
  const details = page.locator('.cm-input-options');
  if (!(await page.getByRole('group', { name: '输入辅助选项' }).isVisible()))
    await details.locator('summary').click();
  await page.getByRole('combobox', { name: '智能标点', exact: true }).selectOption(value);
  await details.locator('summary').click();
  await page.locator('.cm-content').focus();
  await afterVisibleFrame(page);
}
const source = (page: Page) => editorSnapshot(page).then((value) => value.source);

test('render strategy changes presentation only, and source mode or punctuation focus exposes original ASCII', async ({
  editor,
}) => {
  const { page } = editor,
    original = 'He said "hello" -- next...\n\nend';
  await selectAllAndType(page, original);
  const before = await editorSnapshot(page);
  await mode(page, 'render');
  await expect(page.locator('.cm-md-inline-typography')).toHaveCount(4);
  expect(await editorSnapshot(page)).toEqual(before);
  await shortcut(page, '/');
  await expect(page.locator('.cm-md-inline-typography')).toHaveCount(0);
  expect(await source(page)).toBe(original);
  await shortcut(page, '/');
  await expect(page.locator('.cm-md-inline-typography')).toHaveCount(4);
  await page.locator('.cm-md-inline-typography').last().click();
  expect(await source(page)).toBe(original);
  const snapshot = await editorSnapshot(page);
  expect(snapshot.ranges[0]!.head).toBeGreaterThanOrEqual(original.indexOf('...'));
});

test('input strategy produces curly paired quotes, dashes and ellipsis without duplicated closing text', async ({
  editor,
}) => {
  const { page } = editor;
  await mode(page, 'input');
  await page.keyboard.type('He said "hello" -- next...');
  expect(await source(page)).toBe('He said “hello” – next…');
  await page.keyboard.type('.');
  expect(await source(page)).toBe('He said “hello” – next....');
  await shortcut(page, 'Z');
  expect(await source(page)).toBe('He said “hello” – next…');
  await page.keyboard.press('Space');
  await page.keyboard.type('a---');
  expect(await source(page)).toBe('He said “hello” – next… a—');
  await page.keyboard.type('-');
  expect(await source(page)).toBe('He said “hello” – next… a----');
});

test('quotes can convert with pairing disabled, while code and unfinished HTML attributes stay literal', async ({
  editor,
}) => {
  const { page } = editor;
  await mode(page, 'input');
  await page.locator('.cm-input-options summary').click();
  await page.getByRole('checkbox', { name: '括号与引号配对' }).uncheck();
  await page.locator('.cm-input-options summary').click();
  await page.locator('.cm-content').focus();
  await page.keyboard.type('"word"');
  expect(await source(page)).toBe('“word”');
  await selectAllAndType(page, '```js\ncode\n```');
  await shortcut(page, 'Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.type('" -- ...');
  expect(await source(page)).toBe('```js\ncode" -- ...\n```');
  await selectAllAndType(page, '<a title=');
  await page.keyboard.type('"literal...');
  expect(await source(page)).toBe('<a title="literal...');
});

test('tables and directory titles refresh with the same source, while anchors and actual link targets stay unchanged', async ({
  editor,
}) => {
  const { page } = editor,
    original =
      '[TOC]\n\n# "Title"...\n\n| A | B |\n| - | - |\n| "cell"... | https://example.test/a--b.../end |\n\nend';
  await selectAllAndType(page, original);
  const target = await page.locator('.cm-md-toc-link').first().getAttribute('data-heading-anchor');
  await mode(page, 'render');
  await expect(page.locator('.cm-md-table')).toContainText('“cell”…');
  await expect(page.locator('.cm-md-toc-link').first()).toContainText('“Title”…');
  expect(await page.locator('.cm-md-toc-link').first().getAttribute('data-heading-anchor')).toBe(
    target,
  );
  await expect(
    page.locator('[data-preview-href="https://example.test/a--b.../end"]').first(),
  ).toBeVisible();
  expect(await source(page)).toBe(original);
  await mode(page, 'off');
  await expect(page.locator('.cm-md-table')).toContainText('"cell"...');
});

test('each tab retains its strategy and option changes do not add document history', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, 'original "text"...\n\nend');
  const before = await editorSnapshot(page);
  await mode(page, 'render');
  expect(await editorSnapshot(page)).toEqual(before);
  await shortcut(page, 'N');
  await page.locator('.cm-input-options summary').click();
  await expect(page.getByRole('combobox', { name: '智能标点', exact: true })).toHaveValue('off');
  await page.locator('.cm-input-options summary').click();
  await page.getByRole('tab').first().click();
  await page.locator('.cm-input-options summary').click();
  await expect(page.getByRole('combobox', { name: '智能标点', exact: true })).toHaveValue('render');
  await page.locator('.cm-input-options summary').click();
  await page.locator('.cm-content').focus();
  await shortcut(page, 'Z');
  expect(await source(page)).toBe('');
});

test('CDP composition commits literal quotes without pairing or typography conversion, then normal input resumes', async ({
  editor,
}) => {
  const { page } = editor;
  await mode(page, 'input');
  await page.keyboard.type('word ');
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.imeSetComposition', { text: '"', selectionStart: 1, selectionEnd: 1 });
    await expect.poll(() => source(page)).toBe('word "');
    await cdp.send('Input.insertText', { text: '"' });
    await expect.poll(() => source(page)).toBe('word "');
    await page.keyboard.press('Space');
    await page.keyboard.type('"next"');
    expect(await source(page)).toBe('word " “next”');
    await test.info().attach('typography-composition-scope', {
      body: JSON.stringify({ nativeOsImeAcceptance: false, committedAsciiQuoteUnchanged: true }),
      contentType: 'application/json',
    });
  } finally {
    await cdp.detach();
  }
});

test('render mode and option changes save the original BOM and mixed line endings byte-for-byte', async ({
  editor,
}) => {
  const { page } = editor,
    input = join(editor.directory, 'typography.md'),
    output = join(editor.directory, 'typography-copy.md'),
    bytes = Buffer.from('\uFEFF# "Title"...\r\n\r\nbody -- quote "text"\n\nend', 'utf8');
  await writeFile(input, bytes);
  await setDialogs(editor.app, { openPaths: [input], savePath: output });
  await shortcut(page, 'O');
  await expect(page.getByRole('tab', { selected: true })).toContainText('typography.md');
  await shortcut(page, 'End');
  await mode(page, 'render');
  await shortcut(page, 'Shift+S');
  await expect.poll(async () => readFile(output).catch(() => null)).toEqual(bytes);
});

test('strategy transitions keep the current visible source glyph within two CSS pixels in a 100k document', async ({
  editor,
}) => {
  const { page } = editor,
    original =
      Array.from(
        { length: 200 },
        (_, index) => `P${index} "quote" -- ... ` + 'body words '.repeat(80),
      ).join('\n\n') + '\n\nend';
  expect(original.length).toBeGreaterThan(100000);
  await selectAllAndType(page, original);
  await page.locator('.cm-scroller').evaluate((scroller) => {
    scroller.scrollTop = scroller.scrollHeight * 0.5;
  });
  await afterVisibleFrame(page);
  const read = () =>
    page.locator('.cm-content').evaluate((element) => {
      const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }).cmTile
        ?.root?.view;
      if (!view) throw new Error('Missing view');
      const bounds = view.scrollDOM.getBoundingClientRect(),
        content = view.contentDOM.getBoundingClientRect(),
        top = bounds.top + view.scrollDOM.clientTop;
      const position = view.posAtCoords({
          x: Math.max(bounds.left + view.scrollDOM.clientLeft + 1, content.left + 1),
          y: top + 4,
        }),
        coordinates = position === null ? null : view.coordsAtPos(position, 1);
      if (position === null || !coordinates) throw new Error('Missing visible source anchor');
      return { position, top: coordinates.top - top };
    });
  const samples = [];
  for (const value of ['render', 'off'] as const) {
    const anchor = await read();
    await mode(page, value);
    let error = Infinity;
    await expect
      .poll(async () => {
        await afterVisibleFrame(page);
        error = await page.locator('.cm-content').evaluate((element, anchor) => {
          const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } })
            .cmTile?.root?.view;
          if (!view) return Infinity;
          const coordinates = view.coordsAtPos(anchor.position, 1);
          return coordinates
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
    samples.push({ value, anchor, errorPx: error });
  }
  expect(await source(page)).toBe(original);
  await test.info().attach('typography-source-anchors', {
    body: JSON.stringify({ samples }),
    contentType: 'application/json',
  });
});
