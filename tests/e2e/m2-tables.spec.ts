import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { protectClipboard } from './clipboard-guardian';
import { launchNativeEditor } from './native-electron';
import {
  finishDesktopTrace,
  selectAllAndType,
  setDialogs,
  shortcut,
  type RunningEditor,
} from './electron-helpers';

test.use({ trace: 'off' });
let editor: RunningEditor;
let errors: string[];
test.beforeEach(async () => {
  editor = await launchNativeEditor();
  errors = [];
  editor.page.on('pageerror', (error) => errors.push(error.message));
  editor.page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await editor.app.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
});
// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, info) => {
  try {
    if (editor) {
      if (!editor.page.isClosed())
        await editor.page.screenshot({ path: info.outputPath('table-source.png') });
      if (errors.length) {
        await info.attach('renderer-errors', {
          body: JSON.stringify(errors),
          contentType: 'application/json',
        });
        const path = info.outputPath('runtime-error-trace.zip');
        await editor.app.context().tracing.stop({ path });
        await info.attach('runtime-error-trace', { path, contentType: 'application/zip' });
        expect(errors).toEqual([]);
      } else await finishDesktopTrace(editor, info);
    }
  } finally {
    await editor?.close();
  }
});

/** Read-only observation of the one CM state; all inputs use actual keyboard events. */
async function snapshot(page: Page) {
  return page.locator('.cm-content').evaluate((element) => {
    const content = element as HTMLElement & {
      cmTile?: {
        root?: {
          view?: {
            state: {
              doc: { toString(): string };
              selection: { main: { from: number; to: number } };
            };
          };
        };
      };
    };
    const state = content.cmTile?.root?.view?.state;
    if (!state) throw new Error('CodeMirror state unavailable');
    return {
      source: state.doc.toString(),
      from: state.selection.main.from,
      to: state.selection.main.to,
    };
  });
}

test('real Tab navigates source cells, skips delimiter, appends and undoes one row', async () => {
  const { page } = editor;
  const table = '| A | B |\n| - | - |\n| x | y |';
  const source = table + '\n\nafter';
  await selectAllAndType(page, source);
  await shortcut(page, 'Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Tab');
  await expect.poll(() => snapshot(page)).toEqual({ source, from: 6, to: 7 });
  await page.keyboard.press('Tab');
  await expect.poll(() => snapshot(page)).toEqual({ source, from: 22, to: 23 });
  await page.keyboard.press('Shift+Tab');
  await expect.poll(() => snapshot(page)).toEqual({ source, from: 6, to: 7 });
  await shortcut(page, '/');
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'source');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect.poll(() => snapshot(page)).toEqual({ source, from: 26, to: 27 });
  await page.keyboard.press('Tab');
  await expect.poll(async () => (await snapshot(page)).source).toBe(table + '\n|  |  |\n\nafter');
  await shortcut(page, 'z');
  await expect.poll(async () => (await snapshot(page)).source).toBe(source);
});

test('short GFM delimiter, empty cells and missing-cell materialization survive saving', async () => {
  const { page, app, directory } = editor;
  const source = '😀 | 中文 |\n- | - |\nx';
  await selectAllAndType(page, source);
  await shortcut(page, 'End');
  await page.keyboard.press('Tab');
  const expected = source + ' |  |';
  await expect.poll(async () => (await snapshot(page)).source).toBe(expected);
  const target = join(directory, 'table.md');
  await setDialogs(app, { savePath: target });
  await shortcut(page, 'Shift+s');
  await expect.poll(() => readFile(target, 'utf8').catch(() => '')).toBe(expected);
  await shortcut(page, 'z');
  await expect.poll(async () => (await snapshot(page)).source).toBe(source);
});

test('true table preview maps styled UTF-16 cell text back to the complete source without editing it', async () => {
  const { page } = editor;
  const first = '| 名称 | 数值 |\n| :-- | --: |\n| **甲😀** | 1 |';
  const second = '| C | D |\n| - | - |\n| z | w |';
  const source = first + '\n\n' + second + '\n\nend';
  await selectAllAndType(page, source);
  const tables = page.locator('table.cm-md-table');
  await expect(tables).toHaveCount(2);
  await expect(tables.first().locator('thead th')).toHaveText(['名称', '数值']);
  await expect(tables.first().locator('tbody td')).toHaveText(['甲😀', '1']);
  await expect(tables.first().locator('thead th').nth(1)).toHaveCSS('text-align', 'right');
  await tables.first().locator('tbody td').first().click();
  await expect(tables).toHaveCount(1);
  const observed = await snapshot(page);
  expect(observed.source).toBe(source);
  expect(observed.from).toBeGreaterThanOrEqual(source.indexOf('甲'));
  expect(observed.from).toBeLessThanOrEqual(source.indexOf('甲') + 3);
  await expect(page.locator('.cm-line').filter({ hasText: '| **甲😀** | 1 |' })).toBeVisible();
  await expect(tables.first().locator('thead th')).toHaveText(['C', 'D']);
});

test('blank and implicit preview cells reveal source without creating text until Tab', async () => {
  const { page } = editor;
  const source = 'A | B\n- | -\nx\n\nend';
  await selectAllAndType(page, source);
  const table = page.locator('table.cm-md-table');
  await expect(table.locator('tbody td')).toHaveCount(2);
  await table.locator('tbody td').nth(1).click();
  await expect(table).toHaveCount(0);
  await expect.poll(() => snapshot(page)).toEqual({ source, from: 13, to: 13 });
  await page.keyboard.press('Tab');
  await expect.poll(async () => (await snapshot(page)).source).toBe('A | B\n- | -\nx |  |\n\nend');
  await shortcut(page, 'z');
  await expect.poll(async () => (await snapshot(page)).source).toBe(source);
});

test('nested table previews preserve containers and clicking a cell unfolds its list editing unit', async () => {
  const { page } = editor;
  const source =
    '- item\n\n  A | B\n  - | -\n  x | y\n\n  after\n\n> C | D\n> - | -\n> z | w\n\nend';
  await selectAllAndType(page, source);
  const tables = page.locator('table.cm-md-table');
  await expect(tables).toHaveCount(2);
  await expect(tables.nth(1).locator('thead th')).toHaveText(['C', 'D']);
  await expect(page.locator('.cm-md-table-quoted')).toHaveCount(1);
  await tables.first().locator('tbody td').nth(1).click();
  await expect(tables).toHaveCount(1);
  expect((await snapshot(page)).source).toBe(source);
  await expect(page.locator('.cm-line').filter({ hasText: '- item' })).toBeVisible();
  await expect(page.locator('.cm-line').filter({ hasText: '  x | y' })).toBeVisible();
});

test('hover toolbar inserts a row as one undo step and protects the header', async () => {
  const { page } = editor;
  const table = '| A | B |\n| - | - |\n| x | y |';
  const source = table + '\n\nend';
  await selectAllAndType(page, source);
  await page.locator('.cm-md-table tbody td').nth(1).hover();
  const tools = page.getByRole('toolbar', { name: '表格工具' });
  await expect(tools).toBeVisible();
  await tools.getByRole('button', { name: '上方插入行', exact: true }).click();
  await expect
    .poll(async () => (await snapshot(page)).source)
    .toBe('| A | B |\n| - | - |\n|  |  |\n| x | y |\n\nend');
  await shortcut(page, 'z');
  await expect.poll(async () => (await snapshot(page)).source).toBe(source);
  await page.locator('.cm-md-table thead th').first().hover();
  await expect(tools.getByRole('button', { name: '删除数据行', exact: true })).toBeDisabled();
  await expect(tools.getByRole('button', { name: '上移行', exact: true })).toBeDisabled();
});

test('source toolbar keyboard entry moves columns and preserves alignment with one undo', async () => {
  const { page } = editor;
  const source = '| A | B |\n| :-- | --: |\n| x | y |\n\nend';
  await selectAllAndType(page, source);
  await page.locator('.cm-md-table tbody td').first().click();
  await page.keyboard.press('Alt+t');
  const tools = page.getByRole('toolbar', { name: '表格工具' });
  await expect(tools).toBeVisible();
  await expect(tools.getByRole('button', { name: '上方插入行', exact: true })).toBeFocused();
  await tools.getByRole('button', { name: '右移列', exact: true }).click();
  await expect
    .poll(async () => (await snapshot(page)).source)
    .toBe('| B | A |\n| --: | :-- |\n| y | x |\n\nend');
  await shortcut(page, 'z');
  await expect.poll(async () => (await snapshot(page)).source).toBe(source);
});

test('copy table writes exact Markdown to the native clipboard without changing source or selection', async () => {
  const { page } = editor;
  const clipboard = await protectClipboard();
  const table = '| A | B |\n| - | - |\n| x | y |';
  const source = table + '\n\nend';
  try {
    await clipboard.seed();
    const invalid = await page.evaluate(() =>
      window.desktop.writeClipboard({ text: 'invalid object' } as unknown as string),
    );
    expect(invalid.ok).toBe(false);
    await expect.poll(() => clipboard.readText()).toBe('MyEditor controlled test clipboard');
    await selectAllAndType(page, source);
    const before = await snapshot(page);
    await page.locator('.cm-md-table tbody td').first().hover();
    const tools = page.getByRole('toolbar', { name: '表格工具' });
    await tools.getByRole('button', { name: '复制表格 Markdown', exact: true }).click();
    await expect.poll(() => clipboard.readText()).toBe(table);
    expect(await snapshot(page)).toEqual(before);
    await expect(tools.getByRole('status')).toHaveText('已复制');
  } finally {
    await clipboard.restore();
  }
});

test('native Excel TSV paste escapes cells, renders line breaks, saves exactly and undoes once', async () => {
  const { page, app, directory } = editor;
  const clipboard = await protectClipboard();
  const expected =
    '| 名称 | 描述 |\n| --- | --- |\n| 甲😀 | 第一行<br>第二行 \\| \\*literal\\* &lt;br&gt; |';
  try {
    await clipboard.write('名称\t描述\r\n甲😀\t"第一行\r\n第二行 | *literal* <br>"\r\n');
    await page.locator('.cm-content').click();
    await shortcut(page, 'v');
    await expect.poll(async () => (await snapshot(page)).source).toBe(expected);
    await shortcut(page, 'z');
    await expect.poll(async () => (await snapshot(page)).source).toBe('');
    await shortcut(page, 'Shift+z');
    await expect.poll(async () => (await snapshot(page)).source).toBe(expected);
    await shortcut(page, 'End');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('after');
    const full = expected + '\n\nafter';
    await expect.poll(async () => (await snapshot(page)).source).toBe(full);
    const table = page.locator('.cm-md-table');
    await expect(table.locator('tbody td').first()).toHaveText('甲😀');
    await expect(table.locator('tbody td').nth(1)).toHaveText('第一行\n第二行 | *literal* <br>');
    await expect(table.locator('tbody td').nth(1)).toHaveCSS('white-space', 'pre-wrap');
    await setDialogs(app, { savePath: join(directory, 'tsv-paste.md') });
    await shortcut(page, 'Shift+s');
    await expect
      .poll(() => readFile(join(directory, 'tsv-paste.md'), 'utf8').catch(() => ''))
      .toBe(full);
  } finally {
    await clipboard.restore();
  }
});

test('native HTML table paste flattens merges and discards executable or network content', async () => {
  const { page } = editor;
  const clipboard = await protectClipboard();
  const requests: string[] = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url())) requests.push(request.url());
  });
  const html = `<html><body><!--StartFragment--><table onclick="window.__pasteExecuted=true">
    <tr><th colspan="2" style="text-align:center">合并 &amp; 😀</th></tr>
    <tr><td rowspan="2">A</td><td><b>B</b><img src="https://invalid.test/paste-image" alt="图"><script>window.__pasteExecuted=true</script><svg onload="window.__pasteExecuted=true"></svg></td></tr>
    <tr><td>C<br>D<iframe src="https://invalid.test/paste-frame"></iframe></td></tr></table><!--EndFragment--></body></html>`;
  const expected = '| 合并 &amp; 😀 |  |\n| :---: | :---: |\n| A | B图 |\n|  | C<br>D |';
  try {
    await clipboard.write('fallback\ttext', html);
    await page.locator('.cm-content').click();
    await shortcut(page, 'v');
    await expect.poll(async () => (await snapshot(page)).source).toBe(expected);
    await shortcut(page, 'End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('after');
    await expect(page.locator('.cm-md-table thead th')).toHaveText(['合并 & 😀', '']);
    await expect(page.locator('.cm-md-table tbody td')).toHaveText(['A', 'B图', '', 'C\nD']);
    expect(
      await page.evaluate(() => (window as Window & { __pasteExecuted?: boolean }).__pasteExecuted),
    ).toBeUndefined();
    expect(requests).toEqual([]);
    await expect(
      page.locator('.cm-content img, .cm-content iframe, .cm-content svg, .cm-content script'),
    ).toHaveCount(0);
    await page.locator('[data-source-atomic="true"]').filter({ hasText: '&' }).click();
    const clicked = await snapshot(page);
    expect(clicked.source).toBe(expected + '\n\nafter');
    expect(clicked.from).toBeGreaterThanOrEqual(expected.indexOf('&amp;'));
    expect(clicked.from).toBeLessThanOrEqual(expected.indexOf('&amp;') + 5);
  } finally {
    await clipboard.restore();
  }
});

test('native grid paste extends the chosen table without changing the adjacent table and undoes once', async () => {
  const { page } = editor;
  const clipboard = await protectClipboard();
  const first = '| A | B |\n| - | - |\n| x | y |';
  const second = '| C | D |\n| - | - |\n| u | v |';
  const source = first + '\n\n' + second + '\n\nend';
  const expected =
    '| A | B |  |\n| - | - | --- |\n| x | 甲 | 乙 |\n|  | 丙 | 丁 |\n\n' + second + '\n\nend';
  try {
    await selectAllAndType(page, source);
    await page.locator('.cm-md-table').first().locator('tbody td').nth(1).click();
    await clipboard.write('甲\t乙\n丙\t丁\n');
    await shortcut(page, 'v');
    await expect.poll(async () => (await snapshot(page)).source).toBe(expected);
    await shortcut(page, 'z');
    await expect.poll(async () => (await snapshot(page)).source).toBe(source);
    await shortcut(page, '/');
    await shortcut(page, 'v');
    await expect.poll(async () => (await snapshot(page)).source).toBe(expected);
  } finally {
    await clipboard.restore();
  }
});

test('plain paste and code paste retain the native TSV text while malformed HTML reports without editing', async () => {
  const { page } = editor;
  const clipboard = await protectClipboard();
  try {
    const tsv = 'A\tB\nx\ty';
    await clipboard.write(tsv);
    await page.locator('.cm-content').click();
    await shortcut(page, 'Shift+v');
    await expect.poll(async () => (await snapshot(page)).source).toBe(tsv);
    await selectAllAndType(page, '```text\n\n```');
    await shortcut(page, 'Home');
    await page.keyboard.press('ArrowDown');
    await shortcut(page, 'v');
    await expect.poll(async () => (await snapshot(page)).source).toBe('```text\n' + tsv + '\n```');
    await selectAllAndType(page, 'unchanged');
    const before = await snapshot(page);
    await clipboard.write(
      'fallback',
      '<table><tr><td colspan="999999999999999999999">bad</td></tr></table>',
    );
    await shortcut(page, 'v');
    await expect(page.getByRole('alert')).toContainText('合并范围');
    expect(await snapshot(page)).toEqual(before);
  } finally {
    await clipboard.restore();
  }
});

test('every structural toolbar action changes the chosen row or column and undoes independently', async () => {
  const { page } = editor;
  const table = '| A | B |\n| - | - |\n| x | y |\n| p | q |';
  const source = table + '\n\nend';
  const cases = [
    ['下方插入行', 0, 0, '| A | B |\n| - | - |\n| x | y |\n|  |  |\n| p | q |'],
    ['删除数据行', 0, 0, '| A | B |\n| - | - |\n| p | q |'],
    ['上移行', 1, 0, '| A | B |\n| - | - |\n| p | q |\n| x | y |'],
    ['下移行', 0, 0, '| A | B |\n| - | - |\n| p | q |\n| x | y |'],
    ['左侧插入列', 0, 0, '|  | A | B |\n| - | - | - |\n|  | x | y |\n|  | p | q |'],
    ['右侧插入列', 0, 1, '| A | B |  |\n| - | - | - |\n| x | y |  |\n| p | q |  |'],
    ['删除列', 0, 0, '| B |\n| - |\n| y |\n| q |'],
    ['左移列', 0, 1, '| B | A |\n| - | - |\n| y | x |\n| q | p |'],
    ['右移列', 0, 0, '| B | A |\n| - | - |\n| y | x |\n| q | p |'],
    ['列左对齐', 0, 0, '| A | B |\n| :- | - |\n| x | y |\n| p | q |'],
    ['列居中', 0, 0, '| A | B |\n| :-: | - |\n| x | y |\n| p | q |'],
    ['列右对齐', 0, 0, '| A | B |\n| -: | - |\n| x | y |\n| p | q |'],
    ['删除表格', 0, 0, null],
  ] as const;
  await selectAllAndType(page, source);
  for (const [label, row, column, expected] of cases) {
    await page.locator('.cm-md-table tbody tr').nth(row).locator('td').nth(column).hover();
    await page
      .getByRole('toolbar', { name: '表格工具' })
      .getByRole('button', { name: label, exact: true })
      .click();
    await expect
      .poll(async () => (await snapshot(page)).source, label)
      .toBe(expected === null ? '\nend' : expected + '\n\nend');
    await shortcut(page, 'z');
    await expect.poll(async () => (await snapshot(page)).source, label + ' undo').toBe(source);
  }
});

test('a toolbar edit retains the unrelated native pointer cursor after the table', async () => {
  const { page } = editor;
  const source = '| A | B |\n| - | - |\n| x | y |\n\nafter';
  await selectAllAndType(page, source);
  await page.keyboard.down(process.platform === 'darwin' ? 'Meta' : 'Control');
  try {
    await page.locator('.cm-md-table tbody td').first().click();
  } finally {
    await page.keyboard.up(process.platform === 'darwin' ? 'Meta' : 'Control');
  }
  const ranges = () =>
    page.locator('.cm-content').evaluate((element) => {
      const content = element as HTMLElement & {
        cmTile?: {
          root?: {
            view?: { state: { selection: { ranges: Array<{ anchor: number; head: number }> } } };
          };
        };
      };
      return content.cmTile?.root?.view?.state.selection.ranges.map((range) => ({
        anchor: range.anchor,
        head: range.head,
      }));
    });
  await expect.poll(async () => (await ranges())?.length).toBe(2);
  await page.keyboard.press('Alt+t');
  await page
    .getByRole('toolbar', { name: '表格工具' })
    .getByRole('button', { name: '左侧插入列', exact: true })
    .click();
  const expected = '|  | A | B |\n| - | - | - |\n|  | x | y |\n\nafter';
  await expect.poll(async () => (await snapshot(page)).source).toBe(expected);
  const observed = await ranges();
  expect(observed).toHaveLength(2);
  expect(
    observed?.some((range) => range.anchor === expected.length && range.head === expected.length),
  ).toBe(true);
});

test('the hover toolbar remains reachable across the gap above a table', async () => {
  const { page } = editor;
  const source = '| A | B |\n| - | - |\n| x | y |\n\nend';
  await selectAllAndType(page, source);
  await page.locator('.cm-md-table tbody td').first().hover();
  const tools = page.getByRole('toolbar', { name: '表格工具' });
  await expect(tools).toBeVisible();
  const toolbar = await tools.boundingBox();
  const table = await page.locator('.cm-md-block-table').boundingBox();
  expect(toolbar).not.toBeNull();
  expect(table).not.toBeNull();
  await page.mouse.move(toolbar!.x + 20, (toolbar!.y + toolbar!.height + table!.y) / 2);
  await tools.getByRole('button', { name: '删除表格', exact: true }).click();
  await expect.poll(async () => (await snapshot(page)).source).toBe('\nend');
  await shortcut(page, 'z');
  await expect.poll(async () => (await snapshot(page)).source).toBe(source);
});
