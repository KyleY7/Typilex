import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { afterVisibleFrame, selectAllAndType, shortcut, setDialogs } from './electron-helpers';
import { protectClipboard } from './clipboard-guardian';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EditorView } from '@codemirror/view';

test.use({ trace: 'off' });

test('inert HTML styles and comments render safely and active parent groups restore complete source', async ({
  editor,
}) => {
  const { page } = editor;
  const requests: string[] = [];
  page.on('request', (request) => {
    if (/^https?:/.test(request.url())) requests.push(request.url());
  });
  const source =
    'A <u onclick="window.__htmlExecuted=true" style="color:red" src="https://invalid.test/x">**甲😀** &amp;</u> <kbd>K</kbd> <mark>M</mark> <!--note--> <br onclick="window.__htmlExecuted=true">after\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-md-underline')).toHaveText('甲😀 &');
  await expect(page.locator('.cm-md-keyboard')).toHaveText('K');
  await expect(page.locator('.cm-md-highlight')).toHaveText('M');
  await expect(page.locator('.cm-md-comment')).toHaveText('note');
  await expect(page.locator('.cm-md-comment')).toHaveCSS('color', 'rgb(108, 108, 104)');
  await expect(page.locator('.cm-md-inline-break br')).toHaveCount(1);
  await expect(
    page.locator(
      '.cm-content [onclick], .cm-content [src], .cm-content u, .cm-content kbd, .cm-content mark',
    ),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as Window & { __htmlExecuted?: boolean }).__htmlExecuted),
  ).toBeUndefined();
  expect(requests).toEqual([]);
  await page.locator('.cm-md-underline').click();
  await expect(page.locator('.cm-md-underline, .cm-md-strong, .cm-md-inline-entity')).toHaveCount(
    0,
  );
  await expect(page.locator('.cm-line').first()).toContainText(
    '<u onclick="window.__htmlExecuted=true" style="color:red" src="https://invalid.test/x">**甲😀** &amp;</u>',
  );
  expect((await editorSnapshot(page)).source).toBe(source);
  await shortcut(page, 'End');
  await expect(page.locator('.cm-md-underline')).toHaveCount(1);
});

test('entities inherit complete HTML and Markdown styles at both replacement endpoints', async ({
  editor,
}) => {
  const { page } = editor;
  const source =
    'A <u>&amp;</u> <sub>&amp;</sub> <sup>&amp;</sup> <kbd>&amp;</kbd> **&amp;**\n\nend';
  await selectAllAndType(page, source);
  for (const style of ['underline', 'subscript', 'superscript', 'keyboard', 'strong']) {
    const mark = page.locator(`.cm-md-${style}`);
    await expect(mark).toHaveText('&');
    await expect(mark.locator('.cm-md-inline-entity')).toHaveCount(1);
  }
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('decoded entity pointer reveals a source boundary and native edits undo exactly', async ({
  editor,
}) => {
  const { page } = editor;
  const source = 'A &amp; B &#x1F600; C &amp;lt; D\n\nend';
  await selectAllAndType(page, source);
  const entities = page.locator('.cm-md-inline-entity');
  await expect(entities).toHaveText(['&', '😀', '&']);
  await entities.nth(1).click();
  const before = await editorSnapshot(page);
  const position = before.ranges[0]!.head;
  expect([source.indexOf('&#x1F600;'), source.indexOf('&#x1F600;') + 9]).toContain(position);
  expect(before.source).toBe(source);
  await expect(entities).toHaveCount(2);
  await page.keyboard.press('x');
  await expect
    .poll(async () => (await editorSnapshot(page)).source)
    .toBe(source.slice(0, position) + 'x' + source.slice(position));
  await shortcut(page, 'z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source);
  await shortcut(page, 'End');
  await expect(entities).toHaveText(['&', '😀', '&']);
});

test('controlled br introduces one visual line and both keyboard source boundaries remain reachable', async ({
  editor,
}) => {
  const { page } = editor;
  const source = 'A <br> after\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-md-inline-break br')).toHaveCount(1);
  const geometry = await page.locator('.cm-content').evaluate((element, at) => {
    const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }).cmTile
      ?.root?.view;
    if (!view) throw new Error('Missing editor view');
    return {
      first: view.coordsAtPos(0)?.top,
      after: view.coordsAtPos(at)?.top,
      line: view.defaultLineHeight,
    };
  }, source.indexOf('after'));
  expect(geometry.first).toBeDefined();
  expect(geometry.after).toBeDefined();
  expect(Math.abs(geometry.after! - geometry.first! - geometry.line)).toBeLessThanOrEqual(2);
  await shortcut(page, 'Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.cm-md-inline-break')).toHaveCount(0);
  expect([2, 6]).toContain((await editorSnapshot(page)).ranges[0]!.head);
  await expect(page.locator('.cm-line').first()).toHaveText('A <br> after');
  await shortcut(page, 'End');
  await expect(page.locator('.cm-md-inline-break')).toHaveCount(1);
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('heading, quote, multiline list and table share safe projected text without duplicate rows', async ({
  editor,
}) => {
  const { page } = editor;
  const source =
    '# <u>head &amp;</u>\n\n> before<br>after\n\n- first<br\n  title="x">after &amp;\n\n| A | B |\n| - | - |\n| <kbd>K&amp;</kbd><br>tail | other |\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-md-block-heading h1')).toHaveText('head &');
  expect(await page.locator('.cm-md-block-quote .cm-md-block-text').textContent()).toBe(
    'before\nafter',
  );
  await expect(page.locator('.cm-md-block-list-item .cm-md-block-line')).toHaveCount(1);
  expect(await page.locator('.cm-md-block-list-item .cm-md-block-text').textContent()).toBe(
    'first\nafter &',
  );
  expect(await page.locator('.cm-md-table tbody td').first().textContent()).toBe('K&\ntail');
  await page.locator('.cm-md-block-heading [data-source-atomic="true"]').click();
  await expect(page.locator('.cm-md-block-heading')).toHaveCount(0);
  await expect(page.locator('.cm-md-table')).toHaveCount(1);
  const position = (await editorSnapshot(page)).ranges[0]!.head;
  expect([source.indexOf('&amp;'), source.indexOf('&amp;') + 5]).toContain(position);
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('HTML and comment focus, mode changes and Save As preserve mixed EOL and BOM bytes', async ({
  editor,
}) => {
  const { page, app, directory } = editor;
  const raw = 'A <u>甲😀 &amp;</u><br>after\r\n\r\n<!--first\rsecond-->\n\nend';
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(raw)]);
  const file = join(directory, 'html-source.md');
  const copy = join(directory, 'html-copy.md');
  await writeFile(file, bytes);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('html-source.md');
  await expect(page.locator('.cm-md-comment')).toHaveText(['first', 'second']);
  const source = raw.replace(/\r\n?|\n/g, '\n');
  const before = await editorSnapshot(page);
  expect(before.source).toBe(source);
  await page.locator('.cm-md-inline-entity').click();
  const focused = await editorSnapshot(page);
  await shortcut(page, '/');
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'source');
  expect(await editorSnapshot(page)).toEqual(focused);
  await shortcut(page, '/');
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'preview');
  expect(await editorSnapshot(page)).toEqual(focused);
  await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
  await setDialogs(app, { savePath: copy });
  await shortcut(page, 'Shift+S');
  await expect
    .poll(async () => (await readFile(copy).catch(() => Buffer.alloc(0))).equals(bytes))
    .toBe(true);
  expect(await readFile(file)).toEqual(bytes);
});

test('reverse selection and Ctrl/Cmd+C use exact source across text widgets and HTML spans', async ({
  editor,
}) => {
  const { page } = editor;
  const clipboard = await protectClipboard();
  const source = 'A <u>甲😀 &amp;</u><br>after <!--note-->\n\nend';
  try {
    await selectAllAndType(page, source);
    await shortcut(page, 'End');
    await shortcut(page, 'Shift+Home');
    const selected = await editorSnapshot(page);
    expect(selected).toEqual({ source, ranges: [{ anchor: source.length, head: 0 }] });
    await expect(
      page.locator('.cm-md-inline-entity, .cm-md-inline-break, .cm-md-underline, .cm-md-comment'),
    ).toHaveCount(0);
    await shortcut(page, 'c');
    await expect.poll(() => clipboard.readText()).toBe(source);
    await shortcut(page, '/');
    expect(await editorSnapshot(page)).toEqual(selected);
    await shortcut(page, '/');
    expect(await editorSnapshot(page)).toEqual(selected);
  } finally {
    await clipboard.restore();
  }
});

test('synthetic composition freezes inline text widgets until a queued source-mode change commits', async ({
  editor,
}) => {
  const { page } = editor;
  const source = 'A <u>甲 &amp;</u><br>after\n\nend';
  await selectAllAndType(page, source);
  const entity = await page.locator('.cm-md-inline-entity').elementHandle();
  const lineBreak = await page.locator('.cm-md-inline-break').elementHandle();
  if (!entity || !lineBreak) throw new Error('Missing inline widget');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source + 'ni');
  // CDP composition suppresses editor shortcuts. Invoke the actual toolbar
  // handler without moving focus or pretending this is native OS IME coverage.
  await page.getByRole('button', { name: '源码模式', exact: true }).evaluate((button) => {
    (button as HTMLButtonElement).click();
  });
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'preview');
  expect(await entity.evaluate((node) => node.isConnected)).toBe(true);
  expect(await lineBreak.evaluate((node) => node.isConnected)).toBe(true);
  await cdp.send('Input.insertText', { text: '中' });
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'source');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source + '中');
  await expect(page.locator('.cm-md-inline-entity, .cm-md-inline-break')).toHaveCount(0);
  await test.info().attach('composition-scope', {
    body: JSON.stringify({
      nativeOsImeAcceptance: false,
      method: 'Chromium CDP imeSetComposition and programmatic product toolbar click',
    }),
    contentType: 'application/json',
  });
  await entity.dispose();
  await lineBreak.dispose();
  await cdp.detach();
});

test('100k document mode changes preserve a visible source glyph with inline line breaks', async ({
  editor,
}) => {
  const { page } = editor;
  const source =
    Array.from(
      { length: 100 },
      (_, index) =>
        `# Segment ${index}\n\nA &amp;<br>body ${index} ` + 'body words '.repeat(90) + '\n\n',
    ).join('') + 'end';
  expect(source.length).toBeGreaterThan(100000);
  await selectAllAndType(page, source);
  await page.locator('.cm-scroller').evaluate((scroller) => {
    scroller.scrollTop = 16000;
  });
  await afterVisibleFrame(page);
  const anchor = await page.locator('.cm-content').evaluate((element) => {
    const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }).cmTile
      ?.root?.view;
    if (!view) throw new Error('Missing editor view');
    const bounds = view.scrollDOM.getBoundingClientRect();
    const content = view.contentDOM.getBoundingClientRect();
    const viewportTop = bounds.top + view.scrollDOM.clientTop;
    const point = view.posAtCoords({
      x: Math.max(bounds.left + view.scrollDOM.clientLeft + 1, content.left + 1),
      y: viewportTop + 4,
    });
    if (point === null) throw new Error('No visible source point');
    const position = point;
    const glyph = view.coordsAtPos(position, 1);
    if (!glyph) throw new Error('Body glyph outside viewport');
    return { position, top: glyph.top - viewportTop };
  });
  const samples: Array<{ mode: string; errorPx: number }> = [];
  for (const mode of ['source', 'preview']) {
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
          const glyph = view.coordsAtPos(anchor.position, 1);
          return glyph
            ? Math.abs(
                glyph.top -
                  view.scrollDOM.getBoundingClientRect().top -
                  view.scrollDOM.clientTop -
                  anchor.top,
              )
            : 100000;
        }, anchor);
        return errorPx;
      })
      .toBeLessThanOrEqual(2);
    samples.push({ mode, errorPx });
  }
  await test.info().attach('inline-break-source-anchors', {
    body: JSON.stringify({ anchor, samples }),
    contentType: 'application/json',
  });
  expect((await editorSnapshot(page)).source).toBe(source);
});
