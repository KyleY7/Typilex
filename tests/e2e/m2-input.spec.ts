import { test, expect, editorSnapshot, openEditingTools } from './m2-editor-fixture';
import { selectAllAndType, shortcut, setDialogs } from './electron-helpers';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

test.use({ trace: 'off' });
test.beforeEach(openEditingTools);
async function clear(page: Page) {
  await page.locator('.cm-content').focus();
  await shortcut(page, 'A');
  await page.keyboard.press('Backspace');
}
async function options(page: Page) {
  const details = page.locator('.cm-input-options');
  if (!(await details.getAttribute('open'))) {
    if (!(await page.getByRole('group', { name: '输入辅助选项' }).isVisible()))
      await details.locator('summary').click();
  }
}
async function hideOptions(page: Page) {
  if (await page.getByRole('group', { name: '输入辅助选项' }).isVisible())
    await page.locator('.cm-input-options summary').click();
  await page.locator('.cm-content').focus();
}
const source = (page: Page) => editorSnapshot(page).then((value) => value.source);

test('typing a fence keeps language suggestions available and Enter puts the cursor in its balanced body', async ({
  editor,
}) => {
  const { page } = editor;
  await page.locator('.cm-content').focus();
  await page.keyboard.type('```py');
  expect(await source(page)).toBe('```py\n\n```');
  await expect(page.getByRole('option').filter({ hasText: 'Python' })).toBeVisible();
  await page.waitForTimeout(100);
  await page.keyboard.press('Enter');
  expect(await source(page)).toBe('```python\n\n```');
  expect((await editorSnapshot(page)).ranges).toEqual([{ anchor: 10, head: 10 }]);
  await page.keyboard.type('print(1)');
  expect(await source(page)).toBe('```python\nprint(1)\n```');
});

test('emoji suggestions accept complete names, preview Unicode, and reveal unchanged source on click', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, 'begin\n\n');
  await page.keyboard.type(':smi');
  const suggestion = page.getByRole('option').filter({ hasText: ':smile:' });
  await expect(suggestion).toBeVisible();
  await suggestion.click();
  expect(await source(page)).toBe('begin\n\n:smile:');
  await page.keyboard.press('Enter');
  await page.keyboard.type('end');
  await expect(page.locator('.cm-md-inline-emoji')).toHaveText('😄');
  const before = await source(page);
  await page.locator('.cm-md-inline-emoji').click();
  await expect(page.locator('.cm-md-inline-emoji')).toHaveCount(0);
  expect(await source(page)).toBe(before);
});

test('manual emoji completion replaces an existing final colon once and Escape keeps the source', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, ':smi:');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Control+Space');
  await expect(page.getByRole('option').filter({ hasText: ':smile:' })).toBeVisible();
  await page.waitForTimeout(100);
  await page.keyboard.press('Enter');
  expect(await source(page)).toBe(':smile:');
  await clear(page);
  await page.keyboard.type(':smi');
  await expect(page.getByRole('option').filter({ hasText: ':smile:' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  expect(await source(page)).toBe(':smi');
});

test('input options stay with their tab, preserve history, and ignore a disconnected old checkbox', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, 'original');
  const initial = await editorSnapshot(page);
  await options(page);
  const automatic = page.getByRole('checkbox', { name: '自动显示 Emoji 建议' }),
    old = await automatic.elementHandle();
  await automatic.uncheck();
  expect(await editorSnapshot(page)).toEqual(initial);
  await hideOptions(page);
  await clear(page);
  await page.keyboard.type(':smi');
  await page.waitForTimeout(250);
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await page.keyboard.press('Control+Space');
  await expect(page.getByRole('option').filter({ hasText: ':smile:' })).toBeVisible();
  await page.keyboard.press('Escape');
  await shortcut(page, 'N');
  await options(page);
  await expect(page.getByRole('checkbox', { name: '自动显示 Emoji 建议' })).toBeChecked();
  await old!.evaluate((node) => {
    (node as HTMLInputElement).checked = false;
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByRole('checkbox', { name: '自动显示 Emoji 建议' })).toBeChecked();
  await hideOptions(page);
  await page.getByRole('tab').first().click();
  await options(page);
  await expect(page.getByRole('checkbox', { name: '自动显示 Emoji 建议' })).not.toBeChecked();
  expect(await source(page)).toBe(':smi');
});

test('brackets close and skip correctly, empty pairs delete once, and wrapping keeps UTF-16 text selected', async ({
  editor,
}) => {
  const { page } = editor;
  await page.locator('.cm-content').focus();
  await page.keyboard.type('(abc)');
  expect(await source(page)).toBe('(abc)');
  expect((await editorSnapshot(page)).ranges).toEqual([{ anchor: 5, head: 5 }]);
  await clear(page);
  await page.keyboard.type('(');
  expect(await source(page)).toBe('()');
  await page.keyboard.press('Backspace');
  expect(await source(page)).toBe('');
  await shortcut(page, 'Z');
  expect(await source(page)).toBe('()');
  await clear(page);
  await page.keyboard.insertText('甲😀乙');
  await shortcut(page, 'A');
  await page.keyboard.type('*');
  expect(await source(page)).toBe('*甲😀乙*');
  expect((await editorSnapshot(page)).ranges).toEqual([{ anchor: 1, head: 5 }]);
});

test('Markdown delimiters promote to bold and skip one closer per key while code bodies stay literal', async ({
  editor,
}) => {
  const { page } = editor;
  await page.locator('.cm-content').focus();
  await page.keyboard.type('**x**');
  expect(await source(page)).toBe('**x**');
  expect((await editorSnapshot(page)).ranges).toEqual([{ anchor: 5, head: 5 }]);
  await selectAllAndType(page, '```md\nx\n```\n\nend');
  await shortcut(page, 'Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('End');
  await page.keyboard.type('*');
  expect(await source(page)).toBe('```md\nx*\n```\n\nend');
  await page.keyboard.type('(');
  expect(await source(page)).toBe('```md\nx*()\n```\n\nend');
});

test('disabled pairing and bulk paste preserve literal Markdown without any inserted closer', async ({
  editor,
}) => {
  const { page } = editor;
  await options(page);
  await page.getByRole('checkbox', { name: '括号与引号配对' }).uncheck();
  await page.getByRole('checkbox', { name: 'Markdown 符号配对' }).uncheck();
  await hideOptions(page);
  await page.keyboard.type('(*');
  expect(await source(page)).toBe('(*');
  const pasted = '**literal** :smile: (one)\n\n```js\n[]\n```';
  await selectAllAndType(page, pasted);
  expect(await source(page)).toBe(pasted);
});

test('list Enter continues unchecked tasks, numbers and empty nested items with one-level exit', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, '- [x] done');
  await page.keyboard.press('Enter');
  expect(await source(page)).toBe('- [x] done\n- [ ] ');
  await selectAllAndType(page, '3. item');
  await page.keyboard.press('Enter');
  expect(await source(page)).toBe('3. item\n4. ');
  await selectAllAndType(page, '- parent\n  - ');
  await page.keyboard.press('Enter');
  expect(await source(page)).toBe('- parent\n- ');
  await page.keyboard.press('Enter');
  expect(await source(page)).toBe('- parent\n');
});

test('list Tab indents children and continuation lines, undoes once, and retains quote prefixes', async ({
  editor,
}) => {
  const { page } = editor,
    initial = '- outer\n  continuation\n  - child\n- sibling';
  await selectAllAndType(page, initial);
  await shortcut(page, 'Home');
  await page.keyboard.press('End');
  await page.keyboard.press('Tab');
  expect(await source(page)).toBe('  - outer\n    continuation\n    - child\n- sibling');
  await shortcut(page, 'Z');
  expect(await source(page)).toBe(initial);
  await selectAllAndType(page, '> - parent\n>   - child\n> - sibling');
  await shortcut(page, 'Home');
  await page.keyboard.press('End');
  await page.keyboard.press('Tab');
  expect(await source(page)).toBe('>   - parent\n>     - child\n> - sibling');
  await page.keyboard.press('Shift+Tab');
  expect(await source(page)).toBe('> - parent\n>   - child\n> - sibling');
  await options(page);
  await page.getByRole('checkbox', { name: '列表续行与缩进' }).uncheck();
  await hideOptions(page);
  await selectAllAndType(page, '- item');
  await page.keyboard.press('Enter');
  expect(await source(page)).toBe('- item\n');
});

test('composition input does not pair a symbol or accept a suggestion that was already open', async ({
  editor,
}) => {
  const { page } = editor;
  await page.locator('.cm-content').focus();
  await page.keyboard.type(':smi');
  const option = page.getByRole('option').filter({ hasText: ':smile:' });
  await expect(option).toBeVisible();
  const old = await option.elementHandle();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.imeSetComposition', { text: '(', selectionStart: 1, selectionEnd: 1 });
    await expect.poll(() => source(page)).toBe(':smi(');
    const before = await source(page);
    await old!.evaluate((node) =>
      node.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })),
    );
    expect(await source(page)).toBe(before);
    await cdp.send('Input.insertText', { text: '中' });
    await expect.poll(() => source(page)).toBe(':smi中');
    await page.keyboard.press('Space');
    await page.keyboard.type('(');
    expect(await source(page)).toBe(':smi中 ()');
    await test.info().attach('input-composition-scope', {
      body: JSON.stringify({
        nativeOsImeAcceptance: false,
        unsubmittedSymbol: '(',
        noGeneratedCloser: true,
        oldSuggestionRejected: true,
      }),
      contentType: 'application/json',
    });
  } finally {
    await cdp.detach();
  }
});

test('emoji presentation and input option changes save BOM and mixed line endings byte-for-byte', async ({
  editor,
}) => {
  const { page } = editor,
    input = join(editor.directory, 'emoji-input.md'),
    output = join(editor.directory, 'emoji-copy.md');
  const original = Buffer.from(
    '\uFEFF# :smile:\r\n\r\n| A | B |\n| - | - |\r\n| :+1: | 中😀 |\r\n\r\nend',
    'utf8',
  );
  await writeFile(input, original);
  await setDialogs(editor.app, { openPaths: [input], savePath: output });
  await shortcut(page, 'O');
  await expect(page.getByRole('tab', { selected: true })).toContainText('emoji-input.md');
  await shortcut(page, 'End');
  await expect(page.getByRole('heading', { name: '😄', exact: true })).toBeVisible();
  await options(page);
  await page.getByRole('checkbox', { name: '自动显示 Emoji 建议' }).uncheck();
  await hideOptions(page);
  await shortcut(page, 'Shift+S');
  await expect.poll(async () => readFile(output).catch(() => null)).toEqual(original);
});
