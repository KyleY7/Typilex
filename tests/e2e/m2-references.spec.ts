import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, shortcut, setDialogs } from './electron-helpers';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test.use({ trace: 'off' });

test('full, collapsed, shortcut and Unicode reference links render and reveal exact source', async ({
  editor,
}) => {
  const { page } = editor;
  const source =
    'A [**甲😀**][ID] [id][] [Straße][] [missing]\n\n[id]: https://example.invalid "title"\n[STRASSE]: /u\n\nend';
  await selectAllAndType(page, source);
  const links = page.locator('.cm-line [data-reference-label]');
  await expect(links).toHaveText(['甲😀', 'id', 'Straße']);
  await expect(links.first()).toHaveAttribute('data-preview-href', 'https://example.invalid');
  await expect(links.first()).toHaveAttribute('title', /Alt/);
  await links.first().click();
  await expect(page.locator('.cm-line').first()).toContainText('[**甲😀**][ID]');
  await expect(page.locator('.cm-md-strong')).toHaveCount(0);
  expect((await editorSnapshot(page)).source).toBe(source);
  await shortcut(page, 'End');
  await expect(links).toHaveCount(3);
});

test('Alt clicking paragraph, heading and table references and Alt+Enter navigate to the source definition', async ({
  editor,
}) => {
  const { page } = editor;
  const source = '[body][id]\n\n# [heading][id]\n\n| A |\n| - |\n| [cell][id] |\n\n[id]: /u\n\nend';
  await selectAllAndType(page, source);
  const target = source.indexOf('[id]:');
  for (const selector of [
    '.cm-line [data-reference-label]',
    '.cm-md-block-heading [data-reference-label]',
    '.cm-md-table [data-reference-label]',
  ]) {
    await page.locator(selector).click({ modifiers: ['Alt'] });
    await expect
      .poll(async () => (await editorSnapshot(page)).ranges)
      .toEqual([{ anchor: target, head: target }]);
    expect((await editorSnapshot(page)).source).toBe(source);
  }
  await page.locator('.cm-line [data-reference-label]').click();
  await page.keyboard.press('Alt+Enter');
  await expect.poll(async () => (await editorSnapshot(page)).ranges[0]?.head).toBe(target);
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('editing a distant definition refreshes paragraph and table DOM and one undo restores exact source', async ({
  editor,
}) => {
  const { page } = editor;
  const source = '[body][id]\n\n| A |\n| - |\n| [cell][id] |\n\n[id]: /first "old"';
  await selectAllAndType(page, source);
  const links = page.locator('[data-reference-label]');
  await expect(links).toHaveCount(2);
  await shortcut(page, 'End');
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.insertText('[id]: /second "new"');
  for (let index = 0; index < 2; index++) {
    await expect(links.nth(index)).toHaveAttribute('data-preview-href', '/second');
    await expect(links.nth(index)).toHaveAttribute('title', /^new/);
  }
  await shortcut(page, 'z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source);
  for (let index = 0; index < 2; index++)
    await expect(links.nth(index)).toHaveAttribute('data-preview-href', '/first');
});

test('reference focus, navigation and both modes preserve mixed EOL and BOM bytes on Save As', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const raw = '[甲😀][id]\r\n\r\n[id]: /u "T"\r\n\nend';
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(raw)]);
  const file = join(directory, 'reference.md'),
    copy = join(directory, 'reference-copy.md');
  await writeFile(file, bytes);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('reference.md');
  await shortcut(page, 'End');
  await page.locator('[data-reference-label]').click({ modifiers: ['Alt'] });
  const before = await editorSnapshot(page);
  await shortcut(page, '/');
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'source');
  expect(await editorSnapshot(page)).toEqual(before);
  await shortcut(page, '/');
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'preview');
  expect(await editorSnapshot(page)).toEqual(before);
  await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
  await setDialogs(app, { savePath: copy });
  await shortcut(page, 'Shift+S');
  await expect
    .poll(async () => (await readFile(copy).catch(() => Buffer.alloc(0))).equals(bytes))
    .toBe(true);
  expect(await readFile(file)).toEqual(bytes);
});

test('explicit link opening uses the main whitelist and unsafe reference destinations never open', async ({
  editor,
}) => {
  const { app, page } = editor;
  await app.evaluate((electron) => {
    const calls: string[] = [];
    (globalThis as typeof globalThis & { __referenceOpenCalls: string[] }).__referenceOpenCalls =
      calls;
    electron.shell.openExternal = async (url: string) => {
      calls.push(url);
    };
  });
  const source =
    '[safe][id] [unsafe][bad] [direct](https://example.invalid/direct) <hello@example.invalid>\n\n[id]: https://example.invalid/ref\n[bad]: javascript:alert(1)\n\nend';
  await selectAllAndType(page, source);
  for (const href of [
    'https://example.invalid/ref',
    'https://example.invalid/direct',
    'mailto:hello@example.invalid',
  ])
    await page
      .locator(`[data-preview-href="${href}"]`)
      .click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
  await page
    .locator('[data-reference-label="bad"]')
    .click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
  await expect
    .poll(() =>
      app.evaluate(
        () =>
          (globalThis as typeof globalThis & { __referenceOpenCalls: string[] })
            .__referenceOpenCalls,
      ),
    )
    .toEqual([
      'https://example.invalid/ref',
      'https://example.invalid/direct',
      'mailto:hello@example.invalid',
    ]);
  expect((await editorSnapshot(page)).source).toBe(source);
  await expect(page.locator('.cm-content a')).toHaveCount(0);
});

test('synthetic composition blocks reference navigation without replacing its DOM or moving selection', async ({
  editor,
}) => {
  const { page } = editor;
  const source = '[body][id]\n\n[id]: /u\n\nend';
  await selectAllAndType(page, source);
  const link = await page.locator('[data-reference-label]').elementHandle();
  if (!link) throw new Error('Missing reference span');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source + 'ni');
  const before = await editorSnapshot(page);
  await link.evaluate((node) =>
    node.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true, altKey: true, button: 0 }),
    ),
  );
  expect(await editorSnapshot(page)).toEqual(before);
  expect(await link.evaluate((node) => node.isConnected)).toBe(true);
  await cdp.send('Input.insertText', { text: '中' });
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source + '中');
  await page.locator('[data-reference-label]').click({ modifiers: ['Alt'] });
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
    .toBe(source.indexOf('[id]:'));
  await test.info().attach('composition-scope', {
    body: JSON.stringify({
      nativeOsImeAcceptance: false,
      method: 'Chromium CDP composition and programmatic Alt mousedown',
    }),
    contentType: 'application/json',
  });
  await link.dispose();
  await cdp.detach();
});
