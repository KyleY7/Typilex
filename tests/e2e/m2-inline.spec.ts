import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, shortcut, setDialogs } from './electron-helpers';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';

test.use({ trace: 'off' });

test('extended inline preview reveals active syntax and preserves source, dirty and saved bytes across modes', async ({
  editor,
}) => {
  const { page, app, directory } = editor;
  const source = '==甲😀== H~2~O X^2^\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-md-highlight')).toHaveText('甲😀');
  await expect(page.locator('.cm-md-subscript')).toHaveText('2');
  await expect(page.locator('.cm-md-superscript')).toHaveText('2');
  await expect(page.locator('.cm-md-highlight')).toHaveCSS(
    'background-color',
    'rgb(247, 234, 176)',
  );
  const position = await page
    .locator('.cm-md-superscript')
    .evaluate((element) => parseFloat(getComputedStyle(element).top));
  expect(position).toBeLessThan(0);
  await setDialogs(app, { savePath: join(directory, 'inline.md') });
  await shortcut(page, 'Shift+s');
  await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
  await page.locator('.cm-md-highlight').click();
  await expect(page.locator('.cm-md-highlight')).toHaveCount(0);
  await expect(page.locator('.cm-line').first()).toContainText('==甲😀==');
  const focused = await editorSnapshot(page);
  expect(focused.source).toBe(source);
  await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
  await shortcut(page, '/');
  await expect(page.locator('.cm-md-highlight, .cm-md-subscript, .cm-md-superscript')).toHaveCount(
    0,
  );
  expect(await editorSnapshot(page)).toEqual(focused);
  await shortcut(page, '/');
  expect(await editorSnapshot(page)).toEqual(focused);
  await shortcut(page, 'End');
  await expect(page.locator('.cm-md-highlight')).toHaveCount(1);
  await shortcut(page, 's');
  expect(await readFile(join(directory, 'inline.md'), 'utf8')).toBe(source);
});

test('extended inline styles share table and task semantics while cell focus and task editing keep exact Markdown', async ({
  editor,
}) => {
  const { page } = editor;
  const source = '| A | B |\n| - | - |\n| ==甲😀== | H~2~O X^2^ |\n\n- [ ] ==task== H~2~O\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-md-table tbody td').first()).toHaveText('甲😀');
  await expect(page.locator('.cm-md-table tbody td').nth(1)).toHaveText('H2O X2');
  await expect(page.locator('.cm-md-table .cm-md-subscript')).toHaveCount(1);
  await expect(page.locator('.cm-md-table .cm-md-superscript')).toHaveCount(1);
  await expect(page.locator('.cm-md-highlight')).toHaveCount(2);
  const before = await editorSnapshot(page);
  await page.locator('.cm-content').getByRole('checkbox').click();
  await expect
    .poll(async () => (await editorSnapshot(page)).source)
    .toBe(source.replace('[ ]', '[x]'));
  expect((await editorSnapshot(page)).ranges).toEqual(before.ranges);
  await shortcut(page, 'z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source);
  await page.locator('.cm-md-table tbody td').first().click();
  await expect(page.locator('.cm-md-table')).toHaveCount(0);
  await expect(
    page.locator('.cm-line').filter({ hasText: '| ==甲😀== | H~2~O X^2^ |' }),
  ).toBeVisible();
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('empty markers, escaped delimiters and inline/fenced code retain literal text without extension styling', async ({
  editor,
}) => {
  const { page } = editor;
  const source =
    '==\n\n====\n\n===x===\n\n\\==literal==\n\n`==code== H~2~O X^2^`\n\n```text\n==x== H~2~O X^2^\n```\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-md-highlight, .cm-md-subscript, .cm-md-superscript')).toHaveCount(
    0,
  );
  await expect(page.locator('.cm-md-code')).toHaveText('==code== H~2~O X^2^');
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('synthetic composition leaves inactive extended decorations mounted and commits exact source text', async ({
  editor,
}) => {
  const { page } = editor;
  const source = '==mark== H~2~O X^2^\n\nend';
  await selectAllAndType(page, source);
  const old = await page.locator('.cm-md-highlight').elementHandle();
  if (!old) throw new Error('Missing highlighted span');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source + 'ni');
  expect(await old.evaluate((span) => span.isConnected)).toBe(true);
  await expect(page.locator('.cm-md-highlight')).toHaveText('mark');
  await expect(page.locator('.cm-md-subscript')).toHaveCount(1);
  await expect(page.locator('.cm-md-superscript')).toHaveCount(1);
  await cdp.send('Input.insertText', { text: '中' });
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source + '中');
  await test.info().attach('composition-scope', {
    body: JSON.stringify({
      nativeOsImeAcceptance: false,
      method: 'Chromium CDP imeSetComposition',
    }),
    contentType: 'application/json',
  });
  await old.dispose();
  await cdp.detach();
});
