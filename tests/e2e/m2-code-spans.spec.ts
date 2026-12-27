import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, shortcut, setDialogs } from './electron-helpers';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
test.use({ trace: 'off' });

test('padded and multiline code normalizes display, preserves literal payload and restores its whole source on entry', async ({
  editor,
}) => {
  const { page } = editor;
  const source = 'before ` 甲😀\n乙 ` after\n\n`   ` + ` \u00a0 ` + `&amp; <u>x</u>`\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-md-code').first()).toHaveText('甲😀 乙');
  await expect(page.locator('.cm-md-inline-code-space')).toHaveCount(1);
  await expect(page.locator('.cm-md-code').nth(1)).toHaveText('   ');
  await expect(page.locator('.cm-md-code').nth(2)).toHaveText('\u00a0');
  await expect(page.locator('.cm-md-code').nth(3)).toHaveText('&amp; <u>x</u>');
  await expect(page.locator('.cm-md-underline,.cm-md-inline-entity')).toHaveCount(0);
  const target = await page
    .locator('.cm-md-code')
    .first()
    .evaluate((element) => {
      const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        const offset = node.textContent?.indexOf('乙') ?? -1;
        if (offset < 0) continue;
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        const rect = range.getBoundingClientRect();
        return { x: rect.left + 0.2, y: rect.top + rect.height / 2 };
      }
      throw Error('Visible code glyph missing');
    });
  await page.mouse.click(target.x, target.y);
  await expect(page.locator('.cm-md-inline-code-space')).toHaveCount(0);
  const position = (await editorSnapshot(page)).ranges[0]!.head;
  expect(position).toBe(source.indexOf('乙'));
  await page.keyboard.insertText('Z');
  expect((await editorSnapshot(page)).source).toBe(
    source.slice(0, position) + 'Z' + source.slice(position),
  );
  await shortcut(page, 'Z');
  expect((await editorSnapshot(page)).source).toBe(source);
  await shortcut(page, 'End');
  await expect(page.locator('.cm-md-code').first()).toHaveText('甲😀 乙');
});

test('container code retains meaningful continuation spaces and exact widget pointer mapping', async ({
  editor,
}) => {
  const { page } = editor,
    source =
      '> before ` a\n>   甲😀乙 ` after\n\n- code `x\n    y` tail\n\n| A |\n| - |\n| `a\\|b` |\n\nend';
  await selectAllAndType(page, source);
  const quote = page.locator('.cm-md-block').filter({ hasText: 'before' }).first();
  await expect(quote).toHaveText('before a   甲😀乙 after');
  const list = page.locator('.cm-md-block').filter({ hasText: 'code x' }).first();
  await expect(list).toContainText('code x   y tail');
  await expect(page.locator('.cm-md-table tbody td')).toHaveText('a|b');
  const point = await quote
    .locator('[data-source-relative-from]')
    .filter({ hasText: '甲😀乙' })
    .evaluate((element) => {
      const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const node = walk.nextNode();
      if (!node) throw Error('Missing source run');
      const offset = node.textContent!.indexOf('乙'),
        range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + 1);
      const r = range.getBoundingClientRect();
      return { x: r.left + 0.2, y: r.top + r.height / 2 };
    });
  await page.mouse.click(point.x, point.y);
  expect((await editorSnapshot(page)).ranges[0]!.head).toBe(source.indexOf('乙'));
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('code normalization, focus and mode changes preserve BOM, mixed EOL, selection and undo', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const bytes = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('before ` x\r\ny ` after\n\n> code ` a\r\n>   b ` tail\n\nend'),
  ]);
  const file = join(directory, 'code-spans.md'),
    copy = join(directory, 'copy.md');
  await writeFile(file, bytes);
  await setDialogs(app, { openPaths: [file], savePath: copy });
  await shortcut(page, 'O');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('code-spans.md');
  await shortcut(page, 'End');
  const before = await editorSnapshot(page);
  await shortcut(page, '/');
  await shortcut(page, '/');
  expect(await editorSnapshot(page)).toEqual(before);
  await shortcut(page, 'Shift+S');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('copy.md');
  expect(await readFile(copy)).toEqual(bytes);
  expect(await readFile(file)).toEqual(bytes);
  await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
});

test('synthetic composition freezes code normalization until commit and preserves pending source mode', async ({
  editor,
}) => {
  const { app, page } = editor,
    source = 'A ` x\ny ` Z\n\nend';
  await selectAllAndType(page, source);
  const code = await page.locator('.cm-md-code').elementHandle();
  if (!code) throw Error('Missing code preview');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source + 'ni');
  // CM suppresses shortcuts during composition. Exercise the real native-menu
  // command without moving focus away from the composing input.
  await app.evaluate(({ Menu }) => {
    const command = Menu.getApplicationMenu()
      ?.items.flatMap((item) => item.submenu?.items ?? [])
      .find((item) => item.label === '切换源码模式');
    if (!command) throw new Error('Missing native source-mode command');
    command.click();
  });
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'preview');
  expect(await code.evaluate((e) => e.isConnected)).toBe(true);
  await cdp.send('Input.insertText', { text: '中' });
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'source');
  expect((await editorSnapshot(page)).source).toBe(source + '中');
  await shortcut(page, '/');
  await expect(page.locator('.cm-md-code')).toHaveText('x y');
  await code.dispose();
  await cdp.detach();
  await test.info().attach('composition-scope', {
    body: JSON.stringify({
      nativeOsImeAcceptance: false,
      method: 'Chromium CDP imeSetComposition',
    }),
    contentType: 'application/json',
  });
});
