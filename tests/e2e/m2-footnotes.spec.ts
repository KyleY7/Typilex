import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { afterVisibleFrame, selectAllAndType, shortcut, setDialogs } from './electron-helpers';
import { protectClipboard } from './clipboard-guardian';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EditorView } from '@codemirror/view';

test.use({ trace: 'off' });

test('numbered references navigate to multi-paragraph definitions and return to the precise repeated occurrence', async ({
  editor,
}) => {
  const { page } = editor;
  const source =
    'first[^b] second[^a] again[^b] missing[^x]\n\n[^a]: A **strong**\n\n[^b]: B\n\n    second paragraph\n\nend';
  await selectAllAndType(page, source);
  const references = page.locator('.cm-md-inline-footnote .cm-md-footnote-reference');
  await expect(references).toHaveText(['1', '2', '1']);
  await expect(page.locator('.cm-md-block-footnote')).toHaveCount(2);
  const old = await references.first().elementHandle();
  await references.first().click();
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
    .toBe(source.indexOf('[^b]:'));
  await expect(page.locator('.cm-content')).toContainText('    second paragraph');
  expect((await editorSnapshot(page)).source).toBe(source);
  if (!old) throw new Error('Missing original note button');
  expect(await old.evaluate((button) => button.isConnected)).toBe(true);
  await page.keyboard.press('Alt+ArrowLeft');
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
    .toBe(source.indexOf('[^b]') + 2);
  expect(await old.evaluate((button) => button.isConnected)).toBe(false);
  await old.evaluate((button) => (button as HTMLButtonElement).click());
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
    .toBe(source.indexOf('[^b]') + 2);
  await page
    .locator('.cm-md-footnote-caption[data-footnote-label="b"] [data-footnote-occurrence="1"]')
    .click();
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
    .toBe(source.indexOf('[^b]', 10) + 2);
  expect((await editorSnapshot(page)).source).toBe(source);
  await old.dispose();
});

test('footnote buttons in headings, lists and tables map through source coordinates and reveal their complete units on return', async ({
  editor,
}) => {
  const { page } = editor;
  const source = '# H[^n]\n\n- L[^n]\n\n| A |\n| - |\n| T[^n] |\n\n[^n]: note\n\nend';
  await selectAllAndType(page, source);
  for (const [selector, position] of [
    ['.cm-md-block-heading', source.indexOf('[^n]')],
    ['.cm-md-block-list-item', source.indexOf('[^n]', 8)],
    ['.cm-md-table', source.indexOf('[^n]', 25)],
  ] as const) {
    await shortcut(page, 'End');
    await page.locator(`${selector} .cm-md-footnote-reference`).click();
    await expect
      .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
      .toBe(source.indexOf('[^n]:'));
    await page.keyboard.press('Alt+ArrowLeft');
    await expect.poll(async () => (await editorSnapshot(page)).ranges[0]?.head).toBe(position + 2);
    await expect(page.locator(selector)).toHaveCount(0);
    expect((await editorSnapshot(page)).source).toBe(source);
  }
});

test('inserting an earlier note refreshes existing paragraph, table and caption numbers and undoes once', async ({
  editor,
}) => {
  const { page } = editor;
  const source = 'body[^a]\n\n| A |\n| - |\n| [^a] |\n\n[^a]: A\n\n[^b]: B\n\nend';
  await selectAllAndType(page, source);
  await shortcut(page, 'Home');
  await page.keyboard.insertText('[^b] ');
  await shortcut(page, 'End');
  await expect(page.locator('.cm-md-footnote-reference')).toHaveText(['1', '2', '2']);
  await expect(page.locator('.cm-md-footnote-caption[data-footnote-label="a"]')).toContainText(
    '脚注 2',
  );
  await expect(page.locator('.cm-md-footnote-caption[data-footnote-label="b"]')).toContainText(
    '脚注 1',
  );
  await shortcut(page, 'z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source);
  await expect(page.locator('.cm-md-footnote-reference')).toHaveText(['1', '1']);
});

test('note navigation, focus and both modes preserve original mixed EOL and BOM bytes', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const raw = '甲😀[^n]\r\n\r\n[^n]: first\r\n\n    second\r\n\r\nend';
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(raw)]);
  const file = join(directory, 'notes.md'),
    copy = join(directory, 'notes-copy.md');
  await writeFile(file, bytes);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('notes.md');
  await shortcut(page, 'End');
  await page.locator('.cm-md-footnote-reference').click();
  await page.keyboard.press('Alt+ArrowLeft');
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

test('Space and Enter activate accessible footnote controls and source Alt+Enter supports source mode', async ({
  editor,
}) => {
  const { page } = editor;
  const source = 'body[^n]\n\n[^n]: note\n\nend';
  await selectAllAndType(page, source);
  for (const key of ['Space', 'Enter']) {
    await shortcut(page, 'End');
    await page.locator('.cm-md-footnote-reference').focus();
    await page.keyboard.press(key);
    await expect
      .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
      .toBe(source.indexOf('[^n]:'));
    await page.keyboard.press('Alt+ArrowLeft');
    await expect
      .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
      .toBe(source.indexOf('[^n]') + 2);
  }
  await shortcut(page, '/');
  await page.keyboard.press('Alt+Enter');
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
    .toBe(source.indexOf('[^n]:'));
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('synthetic composition keeps footnote controls mounted and blocks both jump and return actions', async ({
  editor,
}) => {
  const { page } = editor;
  const source = 'body[^n]\n\n[^n]: note\n\nend';
  await selectAllAndType(page, source);
  const reference = await page.locator('.cm-md-footnote-reference').elementHandle(),
    back = await page.locator('.cm-md-footnote-return').first().elementHandle();
  if (!reference || !back) throw new Error('Missing note controls');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source + 'ni');
  const before = await editorSnapshot(page);
  for (const button of [reference, back]) {
    await button.evaluate((node) => (node as HTMLButtonElement).click());
    expect(await editorSnapshot(page)).toEqual(before);
    expect(await button.evaluate((node) => node.isConnected)).toBe(true);
  }
  await cdp.send('Input.insertText', { text: '中' });
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source + '中');
  await page.locator('.cm-md-footnote-reference').click();
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0]?.head)
    .toBe(source.indexOf('[^n]:'));
  await test.info().attach('composition-scope', {
    body: JSON.stringify({
      nativeOsImeAcceptance: false,
      method: 'Chromium CDP and programmatic footnote button clicks',
    }),
    contentType: 'application/json',
  });
  await reference.dispose();
  await back.dispose();
  await cdp.detach();
});

test('reverse selection across footnote widgets copies exact Markdown and retains the original selection in both modes', async ({
  editor,
}) => {
  const { page } = editor;
  const clipboard = await protectClipboard();
  const source = '甲😀[^n]\n\n[^n]: **note**\n\n    paragraph\n\nend';
  try {
    await selectAllAndType(page, source);
    await shortcut(page, 'End');
    await shortcut(page, 'Shift+Home');
    const before = await editorSnapshot(page);
    expect(before.ranges).toEqual([{ anchor: source.length, head: 0 }]);
    await expect(page.locator('.cm-md-footnote-reference, .cm-md-block-footnote')).toHaveCount(0);
    await shortcut(page, 'c');
    await expect.poll(() => clipboard.readText()).toBe(source);
    await shortcut(page, '/');
    expect(await editorSnapshot(page)).toEqual(before);
    await shortcut(page, '/');
    expect(await editorSnapshot(page)).toEqual(before);
  } finally {
    await clipboard.restore();
  }
});

test('100k source mode changes keep the first visible glyph within two CSS pixels with numbered notes', async ({
  editor,
}) => {
  const { page } = editor;
  const source =
    Array.from(
      { length: 100 },
      (_, i) => `# Segment ${i}\n\nbody ${i} ` + 'body words '.repeat(90) + `[^n${i % 10}]\n\n`,
    ).join('') +
    Array.from({ length: 10 }, (_, i) => `[^n${i}]: note ${i}\n\n    paragraph ${i}\n\n`).join('') +
    'end';
  expect(source.length).toBeGreaterThan(100000);
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-md-footnote-caption')).not.toHaveCount(0);
  await page.locator('.cm-scroller').evaluate((scroller) => {
    scroller.scrollTop = 16000;
  });
  await afterVisibleFrame(page);
  const readAnchor = () =>
    page.locator('.cm-content').evaluate((element) => {
      const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }).cmTile
        ?.root?.view;
      if (!view) throw new Error('Missing editor view');
      const bounds = view.scrollDOM.getBoundingClientRect(),
        content = view.contentDOM.getBoundingClientRect(),
        top = bounds.top + view.scrollDOM.clientTop;
      const position = view.posAtCoords({
        x: Math.max(bounds.left + view.scrollDOM.clientLeft + 1, content.left + 1),
        y: top + 4,
      });
      const coordinates = position === null ? null : view.coordsAtPos(position, 1);
      if (position === null || !coordinates) throw new Error('Missing visible source glyph');
      return { position, top: coordinates.top - top };
    });
  const initialAnchor = await readAnchor();
  const samples: Array<{
    mode: string;
    errorPx: number;
    anchor: { position: number; top: number };
  }> = [];
  try {
    for (const mode of ['source', 'preview']) {
      const anchor = initialAnchor;
      await shortcut(page, '/');
      await expect(page.locator('.workspace')).toHaveAttribute('data-mode', mode);
      await afterVisibleFrame(page);
      let errorPx = Number.POSITIVE_INFINITY;
      await expect
        .poll(async () => {
          errorPx = await page.locator('.cm-content').evaluate((element, anchor) => {
            const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } })
              .cmTile?.root?.view;
            if (!view) throw new Error('Missing editor view');
            const coordinates = view.coordsAtPos(anchor.position, 1);
            return coordinates
              ? Math.abs(
                  coordinates.top -
                    view.scrollDOM.getBoundingClientRect().top -
                    view.scrollDOM.clientTop -
                    anchor.top,
                )
              : 100000;
          }, anchor);
          return errorPx;
        })
        .toBeLessThanOrEqual(2);
      samples.push({ mode, errorPx, anchor });
    }
  } finally {
    const cycleDrift = await page
      .locator('.cm-content')
      .evaluate((element, anchor) => {
        const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }).cmTile
          ?.root?.view;
        const coordinates = view?.coordsAtPos(anchor.position, 1);
        return view && coordinates
          ? coordinates.top -
              view.scrollDOM.getBoundingClientRect().top -
              view.scrollDOM.clientTop -
              anchor.top
          : null;
      }, initialAnchor)
      .catch(() => null);
    await test.info().attach('footnote-source-anchors', {
      body: JSON.stringify({
        protocol: 'same initial visible source glyph throughout the consecutive mode interaction',
        initialAnchor,
        samples,
        originalPositionCycleDriftPx: cycleDrift,
      }),
      contentType: 'application/json',
    });
  }
  expect((await editorSnapshot(page)).source).toBe(source);
});
