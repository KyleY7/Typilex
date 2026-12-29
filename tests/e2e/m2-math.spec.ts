import { test, expect, editorSnapshot, openEditingTools } from './m2-editor-fixture';
import { selectAllAndType, shortcut, setDialogs } from './electron-helpers';
import { protectClipboard } from './clipboard-guardian';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

test.use({ trace: 'off' });
test.beforeEach(openEditingTools);
test('default engine renders local inline, block, heading and table formulas without network resources', async ({
  editor,
}) => {
  const { page } = editor,
    requests: string[] = [];
  page.context().on('request', (request) => requests.push(request.url()));
  const source =
    '# $a+b$\n\nInline $x^2$ text.\n\n$$\n\\biggl(\\frac{a}{b}\\biggr)\n$$\n\n| H |\n| - |\n| $a\\|b$ |\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-math[data-math-status="ready"]')).toHaveCount(4);
  await expect(page.locator('.cm-math .katex')).toHaveCount(4);
  expect((await editorSnapshot(page)).source).toBe(source);
  expect(requests.filter((url) => /^https?:/.test(url))).toEqual([]);
  expect(requests.some((url) => /katex-engine/.test(url))).toBe(true);
  expect(requests.some((url) => /mathjax-engine/.test(url))).toBe(false);
  await expect.poll(() => page.evaluate(() => document.fonts.check('16px KaTeX_Main'))).toBe(true);
  expect(
    await page.evaluate(async () => {
      const faces = await document.fonts.load('16px KaTeX_Size3', '(');
      return faces.length > 0 && faces.every((face) => face.status === 'loaded');
    }),
  ).toBe(true);
  expect(requests.some((url) => /KaTeX_Size3-Regular[^/]*\.woff2(?:$|\?)/.test(url))).toBe(true);
  await test.info().attach('local-math-requests', {
    body: JSON.stringify(requests),
    contentType: 'application/json',
  });
});

test('switching to MathJax renders SVG and returns to KaTeX without changing source', async ({
  editor,
}) => {
  const { page } = editor,
    source = '$\\mathbb{R}\\subseteq\\mathbb{C}+\\text{中文}$\n\n$$\\sum_{i=1}^n i$$\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-math[data-math-status="ready"]')).toHaveCount(2);
  await page.getByRole('combobox', { name: '公式渲染引擎' }).selectOption('mathjax');
  await expect(page.locator('.cm-math[data-math-engine="mathjax"]')).toHaveCount(2);
  await expect(page.locator('.cm-math mjx-container')).toHaveCount(2);
  await expect(page.locator('.cm-math svg text')).toHaveText('中文');
  await expect(page.locator('.cm-math svg text')).toBeVisible();
  for (const formula of await page.locator('.cm-math').all())
    await expect(formula.locator('svg').first()).toBeVisible();
  await expect(page.locator('.cm-math image, .cm-math a, .cm-math use')).toHaveCount(0);
  expect((await editorSnapshot(page)).source).toBe(source);
  await page.getByRole('combobox', { name: '公式渲染引擎' }).selectOption('katex');
  await expect(page.locator('.cm-math[data-math-engine="katex"]')).toHaveCount(2);
  await expect(page.locator('.cm-math .katex')).toHaveCount(2);
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('pointer and Enter reveal complete TeX and source mode restores exact delimiters', async ({
  editor,
}) => {
  const { page } = editor,
    source = 'Inline $x^2$ text\n\n> $$\n> a+b\n> $$\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-math[data-math-status="ready"]')).toHaveCount(2);
  await page.locator('.cm-md-block-math').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.cm-content')).toContainText('> $$');
  await expect(page.locator('.cm-md-block-math')).toHaveCount(0);
  await shortcut(page, 'End');
  await page.locator('.cm-md-inline-math').click();
  await expect(page.locator('.cm-content')).toContainText('$x^2$');
  expect((await editorSnapshot(page)).source).toBe(source);
  await shortcut(page, '/');
  await expect(page.locator('.cm-math')).toHaveCount(0);
  expect((await editorSnapshot(page)).source).toBe(source);
  await shortcut(page, '/');
});

test('automatic block numbering changes labels without replacing rendered formula content', async ({
  editor,
}) => {
  const { page } = editor,
    source = '$inline$\n\n$$a$$\n\n$$b$$\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-math[data-math-status="ready"]')).toHaveCount(3);
  const handles = await page
    .locator('.cm-md-block-math .cm-math-content > .katex-display')
    .elementHandles();
  expect(handles).toHaveLength(2);
  await page.getByRole('checkbox', { name: '公式自动编号' }).check();
  await expect(page.locator('.cm-md-block-math .cm-math-number')).toHaveText(['(1)', '(2)']);
  for (const handle of handles)
    expect(await handle.evaluate((element) => element.isConnected)).toBe(true);
  await page.getByRole('checkbox', { name: '公式自动编号' }).uncheck();
  await expect(page.locator('.cm-math-number:visible')).toHaveCount(0);
  for (const handle of handles) {
    expect(await handle.evaluate((element) => element.isConnected)).toBe(true);
    await handle.dispose();
  }
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('formula insertion is one undoable edit and preserves the selected source body', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, 'a+b');
  await shortcut(page, 'a');
  await shortcut(page, 'Shift+M');
  expect((await editorSnapshot(page)).source).toBe('$$\na+b\n$$');
  await shortcut(page, 'z');
  expect((await editorSnapshot(page)).source).toBe('a+b');
  await shortcut(page, 'Shift+Z');
  expect((await editorSnapshot(page)).source).toBe('$$\na+b\n$$');
});

test('inserting an earlier formula updates later numbers while retaining its rendered DOM', async ({
  editor,
}) => {
  const { page } = editor,
    source = '$$a$$\n\n$$b$$\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-math[data-math-status="ready"]')).toHaveCount(2);
  await page.getByRole('checkbox', { name: '公式自动编号' }).check();
  const later = await page.locator('.cm-md-block-math .katex-display').nth(1).elementHandle();
  if (!later) throw new Error('Later formula missing');
  await page.locator('.cm-content').click();
  await shortcut(page, 'Home');
  await page.keyboard.insertText('$$new$$\n\n');
  await shortcut(page, 'End');
  await expect(page.locator('.cm-md-block-math .cm-math-number')).toHaveText(['(1)', '(2)', '(3)']);
  expect(await later.evaluate((element) => element.isConnected)).toBe(true);
  expect((await editorSnapshot(page)).source).toBe('$$new$$\n\n' + source);
  await later.dispose();
});

test('tab replacement discards old worker results and retains each document formula options', async ({
  editor,
}) => {
  const { page } = editor,
    first = '$$\\mathbb{R}$$\n\nfirst end',
    second = '$z$\n\nsecond end';
  await selectAllAndType(page, first);
  await page.getByRole('checkbox', { name: '公式自动编号' }).check();
  await page.getByRole('combobox', { name: '公式渲染引擎' }).selectOption('mathjax');
  await page.getByRole('button', { name: '新建', exact: true }).click();
  await selectAllAndType(page, second);
  await expect(page.locator('.cm-math[data-math-engine="katex"]')).toHaveCount(1);
  await expect(page.getByRole('checkbox', { name: '公式自动编号' })).not.toBeChecked();
  expect((await editorSnapshot(page)).source).toBe(second);
  await page.getByRole('tab').first().click();
  await expect(page.getByRole('combobox', { name: '公式渲染引擎' })).toHaveValue('mathjax');
  await expect(page.getByRole('checkbox', { name: '公式自动编号' })).toBeChecked();
  await expect(page.locator('.cm-math[data-math-engine="mathjax"]')).toHaveCount(1);
  expect((await editorSnapshot(page)).source).toBe(first);
});

test('TeX and MathML copy use the native clipboard and retain source and selection', async ({
  editor,
}) => {
  const { page } = editor,
    clipboard = await protectClipboard(),
    source = '$\\frac{a}{b}$\n\nend';
  try {
    await clipboard.seed();
    await expect.poll(() => clipboard.readText()).toBe('MyEditor controlled test clipboard');
    await selectAllAndType(page, source);
    await expect(page.locator('.cm-math[data-math-status="ready"]')).toHaveCount(1);
    await page.locator('.cm-md-inline-math').click();
    const before = await editorSnapshot(page);
    await page.getByRole('button', { name: '复制 TeX', exact: true }).click();
    await expect.poll(() => clipboard.readText()).toBe('\\frac{a}{b}');
    await page.getByRole('button', { name: '复制 MathML', exact: true }).click();
    await expect.poll(() => clipboard.readText()).toContain('<mfrac>');
    expect(await clipboard.readText()).toContain('xmlns="http://www.w3.org/1998/Math/MathML"');
    expect(await editorSnapshot(page)).toEqual(before);
    await page.getByRole('combobox', { name: '公式渲染引擎' }).selectOption('mathjax');
    await page.getByRole('button', { name: '复制 MathML', exact: true }).click();
    await expect.poll(() => clipboard.readText()).toContain('<mfrac>');
    expect(await editorSnapshot(page)).toEqual(before);
  } finally {
    await clipboard.restore();
  }
});

test('invalid formulas show a source error and save reopen preserves exact original bytes', async ({
  editor,
}) => {
  const { page } = editor,
    source = '$\\frac{$\n\n$$\\unknownCommand$$\n\nend',
    path = join(editor.directory, 'math.md');
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-math[data-math-status="error"]')).toHaveCount(2);
  await setDialogs(editor.app, { savePath: path });
  await shortcut(page, 's');
  await expect
    .poll(async () => (await readFile(path).catch(() => Buffer.alloc(0))).toString())
    .toBe(source);
  await shortcut(page, 'w');
  await setDialogs(editor.app, { openPaths: [path] });
  await shortcut(page, 'o');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source);
  await test.info().attach('reopened-math-focus', {
    body: JSON.stringify({
      state: await editorSnapshot(page),
      focus: await page.evaluate(() => ({
        tag: document.activeElement?.tagName,
        class: document.activeElement?.className,
      })),
    }),
    contentType: 'application/json',
  });
  await page.locator('.cm-content').focus();
  await shortcut(page, 'End');
  await expect.poll(async () => (await editorSnapshot(page)).ranges[0]?.head).toBe(source.length);
  await page.getByRole('combobox', { name: '公式渲染引擎' }).selectOption('mathjax');
  await expect(page.locator('.cm-math[data-math-status="error"]')).toHaveCount(2);
});

test('synthetic composition freezes mounted formula DOM and disables engine changes until commit', async ({
  editor,
}) => {
  const { page } = editor,
    source = '$x^2$\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-math[data-math-status="ready"]')).toHaveCount(1);
  const handle = await page.locator('.cm-math .katex').elementHandle();
  if (!handle) throw new Error('Formula missing');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  await expect(page.getByRole('combobox', { name: '公式渲染引擎' })).toBeDisabled();
  expect(await handle.evaluate((element) => element.isConnected)).toBe(true);
  await cdp.send('Input.insertText', { text: '中' });
  await expect(page.getByRole('combobox', { name: '公式渲染引擎' })).toBeEnabled();
  expect((await editorSnapshot(page)).source).toBe(source + '中');
  await test.info().attach('composition-scope', {
    body: JSON.stringify({
      nativeOsImeAcceptance: false,
      method: 'Chromium CDP',
      assertion: 'mounted formula and configuration freeze',
    }),
    contentType: 'application/json',
  });
  await handle.dispose();
  await cdp.detach();
});

test('asynchronous formula engine replacement retains the current visible source glyph within two pixels', async ({
  editor,
}) => {
  const { page } = editor;
  const source =
    Array.from(
      { length: 90 },
      (_, i) =>
        `$$\\frac{a_${i}}{b_${i}}+\\sqrt{x}$$\n\nP${i} ` +
        '中文软换行 source glyph geometry '.repeat(40),
    ).join('\n\n') + '\n\nend';
  await selectAllAndType(page, source);
  await page.locator('.cm-scroller').evaluate((scroller) => {
    scroller.scrollTop = scroller.scrollHeight * 0.5;
  });
  await expect
    .poll(() => page.locator('.cm-math[data-math-status="ready"]').count())
    .toBeGreaterThan(0);
  await page.locator('.cm-scroller').evaluate((scroller) => {
    const bounds = scroller.getBoundingClientRect();
    const line = Array.from(scroller.querySelectorAll<HTMLElement>('.cm-line')).find(
      (node) =>
        /^P\d+ /.test(node.textContent || '') &&
        node.getBoundingClientRect().bottom > bounds.top + 80 &&
        node.getBoundingClientRect().top < bounds.bottom,
    );
    if (!line) throw new Error('Visible math-adjacent paragraph missing');
    scroller.scrollTop += line.getBoundingClientRect().top - bounds.top + 54;
  });
  const anchor = await page.locator('.cm-scroller').evaluate(async (scroller) => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const bounds = scroller.getBoundingClientRect(),
      top = bounds.top + scroller.clientTop;
    const line = Array.from(scroller.querySelectorAll<HTMLElement>('.cm-line')).find(
      (node) =>
        /^P\d+ /.test(node.textContent || '') &&
        node.getBoundingClientRect().top <= top + 4 &&
        node.getBoundingClientRect().bottom > top + 4,
    );
    if (!line) throw new Error('Wrapped paragraph anchor missing');
    const point = document.caretPositionFromPoint(line.getBoundingClientRect().left + 3, top + 4);
    if (
      !point ||
      !line.contains(point.offsetNode) ||
      point.offsetNode.nodeType !== Node.TEXT_NODE ||
      point.offset >= (point.offsetNode.textContent?.length || 0)
    )
      throw new Error('Visible glyph missing');
    const prefix = document.createRange();
    prefix.setStart(line, 0);
    prefix.setEnd(point.offsetNode, point.offset);
    const glyph = document.createRange();
    glyph.setStart(point.offsetNode, point.offset);
    glyph.setEnd(point.offsetNode, point.offset + 1);
    return {
      text: line.textContent!,
      offset: prefix.toString().length,
      top: glyph.getBoundingClientRect().top - top,
    };
  });
  expect(anchor.offset).toBeGreaterThan(0);
  await page.getByRole('combobox', { name: '公式渲染引擎' }).selectOption('mathjax');
  await expect
    .poll(() =>
      page
        .locator('.cm-math')
        .evaluateAll(
          (elements) =>
            elements.length > 0 &&
            elements.every(
              (element) =>
                (element as HTMLElement).dataset.mathStatus === 'ready' &&
                (element as HTMLElement).dataset.mathEngine === 'mathjax',
            ),
        ),
    )
    .toBe(true);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  let errorPx = Infinity;
  await expect
    .poll(async () => {
      errorPx = await page.locator('.cm-scroller').evaluate((scroller, anchor) => {
        const line = Array.from(scroller.querySelectorAll('.cm-line')).find(
          (node) => node.textContent === anchor.text,
        );
        if (!line) return Infinity;
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let remaining = anchor.offset;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (remaining < (node.textContent?.length || 0)) {
            const glyph = document.createRange();
            glyph.setStart(node, remaining);
            glyph.setEnd(node, remaining + 1);
            return Math.abs(
              glyph.getBoundingClientRect().top -
                scroller.getBoundingClientRect().top -
                scroller.clientTop -
                anchor.top,
            );
          }
          remaining -= node.textContent?.length || 0;
        }
        return Infinity;
      }, anchor);
      return errorPx;
    })
    .toBeLessThanOrEqual(2);
  expect((await editorSnapshot(page)).source).toBe(source);
  await test.info().attach('math-visible-source-anchor', {
    body: JSON.stringify({
      anchor,
      sourceOffset: source.indexOf(anchor.text) + anchor.offset,
      errorPx,
      nativeOsImeAcceptance: false,
    }),
    contentType: 'application/json',
  });
});
