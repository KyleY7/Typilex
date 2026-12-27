import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, shortcut, setDialogs } from './electron-helpers';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test.use({ trace: 'off' });

test('quoted Setext and padded-code directory labels navigate exactly and preserve original file bytes', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const source =
    '[toc]\n\n> Quoted heading\n> ===\n\n- Listed heading\n  ---\n\n# before` x `after\n\n# before`   `after\n\nend';
  const raw =
    '\uFEFF' + source.replaceAll('\n', '\r\n').replace('\r\n\r\n# before', '\r\n\n# before');
  const bytes = Buffer.from(raw),
    file = join(directory, 'directory-labels.md'),
    copy = join(directory, 'directory-labels-copy.md');
  await writeFile(file, bytes);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('directory-labels.md');
  await shortcut(page, 'End');
  const buttons = page.locator('.cm-md-toc-link');
  await expect(buttons).toHaveText([
    'Quoted heading',
    'Listed heading',
    'beforexafter',
    'before after',
  ]);
  const anchors = ['quoted-heading', 'listed-heading', 'beforexafter', 'before-after'];
  const positions = [
    'Quoted heading',
    'Listed heading',
    '# before` x `after',
    '# before`   `after',
  ];
  for (let index = 0; index < anchors.length; index++) {
    await expect(buttons.nth(index)).toHaveAttribute('data-heading-anchor', anchors[index]!);
    await buttons.nth(index).click();
    await expect
      .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
      .toBe(source.indexOf(positions[index]!));
  }
  const before = await editorSnapshot(page);
  await shortcut(page, '/');
  await shortcut(page, '/');
  expect(await editorSnapshot(page)).toEqual(before);
  expect(before.source).toBe(source);
  await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
  await setDialogs(app, { savePath: copy });
  await shortcut(page, 'Shift+S');
  await expect
    .poll(async () => (await readFile(copy).catch(() => Buffer.alloc(0))).equals(bytes))
    .toBe(true);
  expect(await readFile(file)).toEqual(bytes);
});

test('metadata and directory cards render safe text, duplicate targets navigate to exact original headings', async ({
  editor,
}) => {
  const { page } = editor;
  const requests: string[] = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url())) requests.push(request.url());
  });
  const source =
    '---\ntitle: "<img src=https://invalid.example/x onerror=alert(1)>"\ncustom: [one, two]\n---\n\n[toc]\n\n# Repeat\n\n## Repeat\n\n# 中文 😀\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-md-block-metadata')).toContainText(
    '<img src=https://invalid.example/x onerror=alert(1)>',
  );
  await expect(page.locator('.cm-md-block-metadata img')).toHaveCount(0);
  const buttons = page.locator('.cm-md-toc-link');
  await expect(buttons).toHaveText(['Repeat', 'Repeat', '中文 😀']);
  await expect(buttons.nth(1)).toHaveAttribute('data-heading-anchor', 'repeat-1');
  await buttons.nth(1).click();
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
    .toBe(source.indexOf('## Repeat'));
  expect((await editorSnapshot(page)).source).toBe(source);
  expect(requests).toEqual([]);
});

test('directory controls support Space/Enter and detached old controls do nothing after source reveal', async ({
  editor,
}) => {
  const { page } = editor,
    source = '[toc]\n\n# Heading\n\nend';
  await selectAllAndType(page, source);
  for (const key of ['Space', 'Enter']) {
    await page.locator('.cm-md-toc-link').focus();
    await page.keyboard.press(key);
    await expect
      .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
      .toBe(source.indexOf('# Heading'));
  }
  const old = await page.locator('.cm-md-toc-link').elementHandle();
  if (!old) throw new Error('Missing directory control');
  await page.locator('.cm-md-block-toc').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.cm-md-block-toc')).toHaveCount(0);
  expect(await old.evaluate((button) => button.isConnected)).toBe(false);
  const before = await editorSnapshot(page);
  await old.evaluate((button) => (button as HTMLButtonElement).click());
  expect(await editorSnapshot(page)).toEqual(before);
  expect(before.source).toBe(source);
  await old.dispose();
});

test('editing a heading updates a distant directory immediately and one undo restores both', async ({
  editor,
}) => {
  const { page } = editor,
    source = '[toc]\n\n# Heading\n\nend';
  await selectAllAndType(page, source);
  await page.locator('.cm-md-toc-link').click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' changed');
  await expect(page.locator('.cm-md-toc-link')).toHaveText('Heading changed');
  await expect(page.locator('.cm-md-toc-link')).toHaveAttribute(
    'data-heading-anchor',
    'heading-changed',
  );
  await shortcut(page, 'z');
  await expect(page.locator('.cm-md-toc-link')).toHaveText('Heading');
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('Ctrl/Cmd fragment links and source Alt+Enter navigate locally without changing source', async ({
  editor,
}) => {
  const { page } = editor,
    source = '[jump](#%E4%B8%AD%E6%96%87)\n\n# 中文\n\nend';
  await selectAllAndType(page, source);
  await page
    .locator('[data-preview-href]')
    .click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
    .toBe(source.indexOf('# 中文'));
  await shortcut(page, '/');
  await shortcut(page, 'Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Alt+Enter');
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
    .toBe(source.indexOf('# 中文'));
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('metadata focus and both modes preserve BOM and mixed EOL bytes on Save As', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const bytes = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('---\r\ntitle: "Document"\r\ncustom: [a,b]\r\n---\r\n\n[toc]\n\n# H\r\n\r\nend'),
  ]);
  const file = join(directory, 'metadata.md'),
    copy = join(directory, 'metadata-copy.md');
  await writeFile(file, bytes);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('metadata.md');
  await shortcut(page, 'End');
  await expect(page.locator('.cm-md-block-metadata')).toContainText('Document');
  await page.locator('.cm-md-block-metadata').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.cm-md-block-metadata')).toHaveCount(0);
  await expect(page.locator('.cm-content')).toContainText('custom: [a,b]');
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

test('invalid metadata remains editable and an unclosed opening fence never hides later headings', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, '---\ntitle: [unclosed\n---\n\n# Body\n\nend');
  await expect(page.locator('.cm-md-block-metadata')).toContainText('YAML 错误');
  await page.locator('.cm-md-block-metadata').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.cm-content')).toContainText('title: [unclosed');
  await selectAllAndType(page, '---\ntitle: [unclosed\n\n# Body\n\nend');
  await expect(page.locator('.cm-md-block-metadata')).toHaveCount(0);
  await expect(page.locator('.cm-md-block-heading')).toContainText('Body');
});

test('synthetic composition freezes directory DOM and blocks navigation until commit', async ({
  editor,
}) => {
  const { page } = editor,
    source = '[toc]\n\n# Heading\n\nend';
  await selectAllAndType(page, source);
  const button = await page.locator('.cm-md-toc-link').elementHandle();
  if (!button) throw new Error('Missing directory control');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source + 'ni');
  const before = await editorSnapshot(page);
  await button.evaluate((node) => (node as HTMLButtonElement).click());
  expect(await editorSnapshot(page)).toEqual(before);
  expect(await button.evaluate((node) => node.isConnected)).toBe(true);
  await cdp.send('Input.insertText', { text: '中' });
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source + '中');
  await page.locator('.cm-md-toc-link').click();
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
    .toBe(source.indexOf('# Heading'));
  await test.info().attach('composition-scope', {
    body: JSON.stringify({
      nativeOsImeAcceptance: false,
      method: 'Chromium CDP and programmatic directory click',
    }),
    contentType: 'application/json',
  });
  await button.dispose();
  await cdp.detach();
});

test('a directory at the start of a 100k document includes and reaches a distant heading without first scrolling to it', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const source = '[toc]\n\n# First\n\n' + 'body text 甲😀\n\n'.repeat(7200) + '# Last 中文\n\nend';
  expect(source.length).toBeGreaterThan(100_000);
  const file = join(directory, 'long-directory.md');
  await writeFile(file, source);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('long-directory.md');
  await page.locator('.cm-content').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.cm-md-toc-link')).toHaveText(['First', 'Last 中文']);
  await expect(page.locator('.cm-md-block-toc')).not.toContainText('目录更新中');
  await page.locator('.cm-md-toc-link').last().click();
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
    .toBe(source.indexOf('# Last 中文'));
  expect((await editorSnapshot(page)).source).toBe(source);
});
