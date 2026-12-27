import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, shortcut, setDialogs } from './electron-helpers';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test.use({ trace: 'off' });

test('five alert types have distinct colors and accessible fixed text captions', async ({
  editor,
}) => {
  const { page } = editor;
  const types = ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'];
  const source =
    types.map((type) => `> [!${type}]\n> first **bold**\n>\n> second`).join('\n\nplain\n\n') +
    '\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-md-callout')).toHaveCount(15);
  await expect(page.locator('.cm-md-callout-gap')).toHaveCount(5);
  await expect(page.locator('.cm-line').filter({ hasText: /^>$/ })).toHaveCount(0);
  const colors = [
    'rgb(9, 105, 218)',
    'rgb(26, 127, 55)',
    'rgb(130, 80, 223)',
    'rgb(154, 103, 0)',
    'rgb(207, 34, 46)',
  ];
  for (let index = 0; index < types.length; index++) {
    const blocks = page.locator(`.cm-md-callout[data-callout-type="${types[index]}"]`);
    await expect(blocks).toHaveCount(3);
    await expect(blocks.first()).toHaveCSS('border-inline-start-color', colors[index]!);
    await expect(blocks.first().locator('.cm-md-callout-title')).toHaveCount(1);
    await expect(blocks.last().locator('.cm-md-callout-title')).toHaveCount(0);
    await expect(blocks.first().locator('.cm-md-callout-icon')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
  }
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('caption and body clicks reveal their own paragraph source and stale wrapper Enter does nothing', async ({
  editor,
}) => {
  const { page } = editor,
    source = '> [!NOTE]\n> first\n>\n> second **bold**\n\nend';
  await selectAllAndType(page, source);
  const old = await page.locator('.cm-md-callout').first().elementHandle();
  if (!old) throw new Error('Missing callout wrapper');
  await page.locator('.cm-md-callout-title').click();
  await expect.poll(async () => (await editorSnapshot(page)).ranges[0]?.head).toBe(0);
  await expect(page.locator('.cm-content')).toContainText('> [!NOTE]');
  await expect(page.locator('.cm-md-callout:not(.cm-md-callout-gap)')).toHaveCount(1);
  await expect(page.locator('.cm-md-callout-gap')).toHaveCount(1);
  await page.locator('.cm-md-callout').getByText('second', { exact: false }).click();
  const before = await editorSnapshot(page);
  expect(before.ranges[0]!.head).toBeGreaterThanOrEqual(source.indexOf('> second'));
  await expect(page.locator('.cm-md-callout-title')).toHaveCount(1);
  await expect(page.locator('.cm-content')).toContainText('> second **bold**');
  expect(await old.evaluate((node) => node.isConnected)).toBe(false);
  await old.evaluate((node) =>
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  expect(await editorSnapshot(page)).toEqual(before);
  expect(before.source).toBe(source);
  await old.dispose();
  await page.locator('.cm-md-callout-gap').focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
    .toBe(source.indexOf('\n>\n') + 1);
  await expect(page.locator('.cm-md-callout-gap')).toHaveCount(0);
  await expect(page.locator('.cm-line').filter({ hasText: /^>$/ })).toHaveCount(1);
  await expect(page.locator('.cm-md-callout')).toHaveCount(2);
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('changing the marker refreshes remote paragraph colors and undoes as one edit', async ({
  editor,
}) => {
  const { page } = editor,
    source = '> [!NOTE]\n> first\n>\n> second\n\nend';
  await selectAllAndType(page, source);
  await page.locator('.cm-md-callout-title').click();
  await page.keyboard.press('Home');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.insertText('TIP');
  await shortcut(page, 'End');
  await expect(page.locator('.cm-md-callout[data-callout-type="TIP"]')).toHaveCount(3);
  expect((await editorSnapshot(page)).source).toBe(source.replace('[!NOTE]', '[!TIP]'));
  await shortcut(page, 'z');
  await shortcut(page, 'End');
  await expect(page.locator('.cm-md-callout[data-callout-type="NOTE"]')).toHaveCount(3);
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('invalid, nested and code markers retain their literal source and ordinary quote rendering', async ({
  editor,
}) => {
  const { page } = editor;
  const source =
    '> [!OTHER]\n> body\n\nplain\n\n> [!NOTE] suffix\n> body\n\n- > [!TIP]\n  > nested\n\n```\n> [!WARNING]\n```\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-md-callout')).toHaveCount(0);
  await expect(page.locator('.cm-content')).toContainText('[!OTHER]');
  await expect(page.locator('.cm-content')).toContainText('[!NOTE] suffix');
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('callout paragraph focus and both modes preserve BOM and mixed EOL bytes', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const bytes = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('> [!IMPORTANT]\r\n> 甲😀 **body**\r\n>\r\n> second\n\nend'),
  ]);
  const file = join(directory, 'callouts.md'),
    copy = join(directory, 'callouts-copy.md');
  await writeFile(file, bytes);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('callouts.md');
  await shortcut(page, 'End');
  await page.locator('.cm-md-callout-title').click();
  const before = await editorSnapshot(page);
  await shortcut(page, '/');
  await shortcut(page, '/');
  expect(await editorSnapshot(page)).toEqual(before);
  await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
  await setDialogs(app, { savePath: copy });
  await shortcut(page, 'Shift+S');
  await expect
    .poll(async () => (await readFile(copy).catch(() => Buffer.alloc(0))).equals(bytes))
    .toBe(true);
  expect(await readFile(file)).toEqual(bytes);
});

test('synthetic composition retains inactive callout DOM and blocks its Enter source action until commit', async ({
  editor,
}) => {
  const { page } = editor,
    source = '> [!CAUTION]\n> body\n\nend';
  await selectAllAndType(page, source);
  const wrapper = await page.locator('.cm-md-callout').elementHandle();
  if (!wrapper) throw new Error('Missing callout');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source + 'ni');
  const before = await editorSnapshot(page);
  await wrapper.evaluate((node) =>
    node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  expect(await editorSnapshot(page)).toEqual(before);
  expect(await wrapper.evaluate((node) => node.isConnected)).toBe(true);
  await cdp.send('Input.insertText', { text: '中' });
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source + '中');
  await page.locator('.cm-md-callout-title').click();
  await expect.poll(async () => (await editorSnapshot(page)).ranges[0]?.head).toBe(0);
  await test.info().attach('composition-scope', {
    body: JSON.stringify({
      nativeOsImeAcceptance: false,
      method: 'Chromium CDP and programmatic wrapper Enter',
    }),
    contentType: 'application/json',
  });
  await wrapper.dispose();
  await cdp.detach();
});

test('tasks inside an alert retain native pointer toggles and exact one-character undo', async ({
  editor,
}) => {
  const { page } = editor,
    source = '> [!TIP]\n>\n> - [ ] task\n\nend';
  await selectAllAndType(page, source);
  await page.locator('.cm-md-callout .cm-md-task-checkbox').click();
  expect((await editorSnapshot(page)).source).toBe(source.replace('[ ]', '[x]'));
  await expect(page.locator('.cm-md-callout .cm-md-task-checkbox')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await shortcut(page, 'z');
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('tables inside an alert retain source Tab navigation, quote prefixes and row-append undo', async ({
  editor,
}) => {
  const { page } = editor,
    source = '> [!NOTE]\n>\n> | A |\n> | - |\n> | B |\n\nend';
  await selectAllAndType(page, source);
  await page.locator('.cm-md-callout .cm-md-table td').click();
  await expect(page.locator('.cm-md-table')).toHaveCount(0);
  await page.keyboard.press('Tab');
  const after = await editorSnapshot(page);
  expect(after.source).not.toBe(source);
  expect(after.source).toContain('> | A |\n> | - |\n> | B |\n> |');
  await shortcut(page, 'z');
  expect((await editorSnapshot(page)).source).toBe(source);
});
