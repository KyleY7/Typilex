import { test, expect, editorSnapshot, openEditingTools } from './m2-editor-fixture';
import { selectAllAndType, shortcut, afterVisibleFrame, setDialogs } from './electron-helpers';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { EditorView } from '@codemirror/view';
test.use({ trace: 'off' });
test.beforeEach(openEditingTools);
const source = (page: Page) => editorSnapshot(page).then((snapshot) => snapshot.source);
async function options(page: Page, values: Record<string, boolean>) {
  const pane = page.locator('.cm-syntax-options');
  if (!(await page.getByRole('group', { name: 'Markdown 语法选项', exact: true }).isVisible()))
    await pane.locator('summary').click();
  for (const [name, checked] of Object.entries(values))
    await pane.getByRole('checkbox', { name, exact: true }).setChecked(checked);
  await pane.locator('summary').click();
  await page.locator('.cm-content').focus();
  await afterVisibleFrame(page);
}

test('strict mode preserves GFM headings while relaxed mode adds no-gap headings and directory targets without changing source', async ({
  editor,
}) => {
  const { page } = editor,
    original = '[TOC]\n\n#Title\n\n## 中文\n\nend';
  await selectAllAndType(page, original);
  const before = await editorSnapshot(page);
  await expect(page.locator('.cm-md-block-heading')).toHaveCount(1);
  await expect(page.locator('.cm-md-toc-link')).toHaveText(['中文']);
  await options(page, { 严格模式: false });
  await expect(page.locator('.cm-md-block-heading')).toHaveCount(2);
  await expect(page.locator('.cm-md-toc-link')).toHaveText(['Title', '中文']);
  expect(await editorSnapshot(page)).toEqual(before);
  await options(page, { 严格模式: true });
  await expect(page.locator('.cm-md-block-heading')).toHaveCount(1);
  await expect(page.locator('.cm-md-toc-link')).toHaveText(['中文']);
  expect(await source(page)).toBe(original);
});

test('relaxed headings reveal their exact original marker on focus and retain the mode across code highlighting changes', async ({
  editor,
}) => {
  const { page } = editor,
    original = '##中文😀\n\nend';
  await selectAllAndType(page, original);
  await options(page, { 严格模式: false });
  await page.getByRole('checkbox', { name: '代码高亮', exact: true }).uncheck();
  await page.getByRole('checkbox', { name: '代码高亮', exact: true }).check();
  await expect(page.locator('.cm-md-block-heading')).toHaveText('中文😀');
  await page.locator('.cm-md-block-heading').click();
  await expect(page.locator('.cm-md-block-heading')).toHaveCount(0);
  await expect(page.locator('.cm-line').first()).toContainText('##中文😀');
  expect(await source(page)).toBe(original);
});

test('collapsed prose newlines reveal on cursor entry and native selection replaces only the original LF with one undo', async ({
  editor,
}) => {
  const { page } = editor,
    original = 'one\n**two**\n\nend';
  await selectAllAndType(page, original);
  await options(page, { 保留段内单换行: false });
  await expect(page.locator('.cm-md-inline-softbreak')).toHaveCount(1);
  await expect(page.locator('.cm-line').first()).toContainText('one two');
  await shortcut(page, 'Home');
  for (let index = 0; index < 3; index++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('.cm-md-inline-softbreak')).toHaveCount(0);
  await page.keyboard.press('Shift+ArrowRight');
  const selected = await editorSnapshot(page),
    range = selected.ranges[0]!;
  expect(
    selected.source.slice(Math.min(range.anchor, range.head), Math.max(range.anchor, range.head)),
  ).toBe('\n');
  await page.keyboard.type('X');
  expect(await source(page)).toBe('oneX**two**\n\nend');
  await shortcut(page, 'Z');
  expect(await source(page)).toBe(original);
});

test('collapsed quote and list continuations share one preview row and restore complete source on entry', async ({
  editor,
}) => {
  const { page } = editor,
    original = '> first\n> second\n\n- one\n  two\n\nend';
  await selectAllAndType(page, original);
  await options(page, { 保留段内单换行: false });
  await expect(page.locator('.cm-md-block-quote .cm-md-block-line')).toHaveText('first second');
  await expect(page.locator('.cm-md-block-list-item .cm-md-block-line')).toContainText('one two');
  await page.locator('.cm-md-block-quote').click();
  await expect(page.locator('.cm-md-block-quote')).toHaveCount(0);
  await expect(page.locator('.cm-line').filter({ hasText: '> first' })).toHaveCount(1);
  await expect(page.locator('.cm-line').filter({ hasText: '> second' })).toHaveCount(1);
  expect(await source(page)).toBe(original);
});

test('Markdown hard breaks remain one visual line break when ordinary LF and HTML br rendering are disabled', async ({
  editor,
}) => {
  const { page } = editor,
    original = 'one  \ntwo\n\nthree' + String.fromCharCode(92) + '\nfour\n\na<br>b\n\nend';
  await selectAllAndType(page, original);
  await expect(page.locator('.cm-md-inline-break')).toHaveCount(3);
  await options(page, { 保留段内单换行: false, '将 HTML br 显示为换行': false });
  await expect(page.locator('.cm-md-inline-break')).toHaveCount(2);
  await expect(page.locator('.cm-md-inline-softbreak')).toHaveCount(0);
  const distances = await page.locator('.cm-content').evaluate(
    (element, positions) => {
      const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }).cmTile
        ?.root?.view;
      if (!view) throw new Error('Missing view');
      return positions.map(([from, to]) => {
        const before = view.coordsAtPos(from),
          after = view.coordsAtPos(to);
        if (!before || !after) throw new Error('Missing source coordinates');
        return after.top - before.top;
      });
    },
    [
      [0, original.indexOf('two')],
      [original.indexOf('three'), original.indexOf('four')],
    ],
  );
  expect(distances.every((distance) => distance > 20 && distance < 40)).toBe(true);
  await test.info().attach('markdown-hard-break-geometry', {
    body: JSON.stringify({ distances, minimumExclusive: 20, maximumExclusive: 40 }),
    contentType: 'application/json',
  });
  await expect(page.locator('.cm-content')).toContainText('a<br>b');
  expect(await source(page)).toBe(original);
});

test('literal HTML br refreshes tables and directory display without changing link anchors or Markdown', async ({
  editor,
}) => {
  const { page } = editor,
    original = '[TOC]\n\n# a<br>b\n\n| A |\n| - |\n| left<br/>right |\n\nend';
  await selectAllAndType(page, original);
  const anchor = await page.locator('.cm-md-toc-link').getAttribute('data-heading-anchor');
  await expect(page.locator('.cm-md-table tbody td')).toHaveText('left\nright');
  await options(page, { '将 HTML br 显示为换行': false });
  await expect(page.locator('.cm-md-table tbody td')).toHaveText('left<br/>right');
  await expect(page.locator('.cm-md-toc-link')).toHaveText('a<br>b');
  expect(await page.locator('.cm-md-toc-link').getAttribute('data-heading-anchor')).toBe(anchor);
  expect(await source(page)).toBe(original);
});

test('first-line indentation applies to ordinary paragraphs only and disappears in source mode', async ({
  editor,
}) => {
  const { page } = editor,
    original = 'one\ncontinued\n\n# Heading\n\n> quote\n\n- list\n\nend';
  await selectAllAndType(page, original);
  const before = await editorSnapshot(page);
  await options(page, { 正文首行缩进: true });
  await expect(page.locator('.cm-md-paragraph-indent')).toHaveCount(2);
  const metrics = await page
    .locator('.cm-md-paragraph-indent')
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element);
      return { indent: parseFloat(style.textIndent), font: parseFloat(style.fontSize) };
    });
  expect(metrics.indent).toBeCloseTo(metrics.font * 2, 3);
  expect(await editorSnapshot(page)).toEqual(before);
  await shortcut(page, '/');
  await expect(page.locator('.cm-md-paragraph-indent')).toHaveCount(0);
  await shortcut(page, '/');
  await expect(page.locator('.cm-md-paragraph-indent')).toHaveCount(2);
  expect(await source(page)).toBe(original);
});

test('each tab retains formatting options and rejects controls from the older document without adding undo steps', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, '#Title\none\nnext\n\nend');
  await options(page, {
    严格模式: false,
    保留段内单换行: false,
    '将 HTML br 显示为换行': false,
    正文首行缩进: true,
  });
  const old = await page.locator('.cm-syntax-options input[aria-label="严格模式"]').elementHandle();
  await shortcut(page, 'N');
  await page.locator('.cm-syntax-options summary').click();
  await expect(page.getByRole('checkbox', { name: '严格模式', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '保留段内单换行', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '正文首行缩进', exact: true })).not.toBeChecked();
  await old!.evaluate((node) => {
    (node as HTMLInputElement).checked = true;
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.getByRole('tab').first().click();
  await page.locator('.cm-syntax-options summary').click();
  await expect(page.getByRole('checkbox', { name: '严格模式', exact: true })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: '正文首行缩进', exact: true })).toBeChecked();
  await page.locator('.cm-syntax-options summary').click();
  await page.locator('.cm-content').focus();
  await shortcut(page, 'Z');
  expect(await source(page)).toBe('');
});

test('synthetic composition freezes indentation and rejects retained formatting controls until commit', async ({
  editor,
}) => {
  const { page } = editor,
    original = 'one\ntwo\n\nend';
  await selectAllAndType(page, original);
  await options(page, { 正文首行缩进: true });
  const old = await page
    .locator('.cm-syntax-options input[aria-label="正文首行缩进"]')
    .elementHandle();
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.imeSetComposition', { text: '中', selectionStart: 1, selectionEnd: 1 });
    await expect.poll(() => source(page)).toBe(original + '中');
    await old!.evaluate((node) => {
      (node as HTMLInputElement).checked = false;
      node.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(await old!.evaluate((node) => (node as HTMLInputElement).checked)).toBe(true);
    await expect(page.locator('.cm-md-paragraph-indent')).toHaveCount(2);
    await cdp.send('Input.insertText', { text: '中' });
    await expect.poll(() => source(page)).toBe(original + '中');
    await options(page, { 正文首行缩进: false });
    await expect(page.locator('.cm-md-paragraph-indent')).toHaveCount(0);
    await test.info().attach('formatting-composition-scope', {
      body: JSON.stringify({
        nativeOsImeAcceptance: false,
        retainedControlRejected: true,
        indentationFrozen: true,
      }),
      contentType: 'application/json',
    });
  } finally {
    await cdp.detach();
  }
});

test('strict and layout changes preserve original BOM and mixed line endings byte for byte on Save As', async ({
  editor,
}) => {
  const { page } = editor,
    input = join(editor.directory, 'formatting.md'),
    output = join(editor.directory, 'formatting-copy.md'),
    bytes = Buffer.from('\uFEFF#Title\r\n\r\nbody  \r\nother<br>\n\nend', 'utf8');
  await writeFile(input, bytes);
  await setDialogs(editor.app, { openPaths: [input], savePath: output });
  await shortcut(page, 'O');
  await expect(page.getByRole('tab', { selected: true })).toContainText('formatting.md');
  await options(page, {
    严格模式: false,
    保留段内单换行: false,
    '将 HTML br 显示为换行': false,
    正文首行缩进: true,
  });
  await shortcut(page, 'Shift+S');
  await expect.poll(async () => readFile(output).catch(() => null)).toEqual(bytes);
});

test('each formatting change preserves the current visible source glyph in a plain 100k document', async ({
  editor,
}) => {
  const { page } = editor,
    original =
      Array.from(
        { length: 150 },
        (_, index) =>
          `P${index} ` + 'body words '.repeat(50) + '\ncontinued ' + 'more words '.repeat(50),
      ).join('\n\n') + '\n\nend';
  expect(original.length).toBeGreaterThan(100000);
  await selectAllAndType(page, original);
  await page.locator('.cm-scroller').evaluate((scroller) => {
    scroller.scrollTop = scroller.scrollHeight * 0.5;
  });
  await afterVisibleFrame(page);
  await page.locator('.cm-content').evaluate((element) => {
    const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }).cmTile
      ?.root?.view;
    if (!view) throw new Error('Missing view');
    type Anchor = { position: number; top: number };
    const originalDispatch = view.dispatch;
    let reading = false;
    const observed = ((...specs: unknown[]) => {
      const changesLayout = specs.some((spec) => {
        const effects = (spec as { effects?: unknown }).effects;
        return (Array.isArray(effects) ? effects : effects ? [effects] : []).some((effect) => {
          const value = (effect as { value?: unknown }).value;
          return (
            typeof value === 'boolean' ||
            (!!value &&
              typeof value === 'object' &&
              ['strict', 'preserveSingleNewline', 'renderHtmlBreaks', 'firstLineIndent'].some(
                (key) => Object.hasOwn(value, key),
              ))
          );
        });
      });
      if (changesLayout && !reading) {
        reading = true;
        try {
          const bounds = view.scrollDOM.getBoundingClientRect(),
            content = view.contentDOM.getBoundingClientRect(),
            top = bounds.top + view.scrollDOM.clientTop;
          const position = view.posAtCoords({
              x: Math.max(bounds.left + view.scrollDOM.clientLeft + 1, content.left + 1),
              y: top + 4,
            }),
            coordinates = position === null ? null : view.coordsAtPos(position, 1);
          if (position === null || !coordinates) throw new Error('Missing transition source glyph');
          observed.sourceAnchor = { position, top: coordinates.top - top };
        } finally {
          reading = false;
        }
      }
      Reflect.apply(originalDispatch, view, specs);
    }) as EditorView['dispatch'] & { sourceAnchor?: Anchor };
    view.dispatch = observed;
  });
  const samples = [];
  const transitions: Array<{ settings?: Record<string, boolean>; sourceMode?: boolean }> = [
    { settings: { 正文首行缩进: true } },
    { settings: { 保留段内单换行: false } },
    { settings: { '将 HTML br 显示为换行': false } },
    { settings: { 严格模式: false } },
    { sourceMode: true },
    { sourceMode: false },
    { settings: { 正文首行缩进: false } },
    { settings: { 保留段内单换行: true } },
  ];
  let modeAnchor: { position: number; top: number } | undefined;
  for (const transition of transitions) {
    if (transition.settings) modeAnchor = undefined;
    const beforeAction = await page.locator('.cm-content').evaluate((element) => {
      const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }).cmTile
        ?.root?.view;
      if (!view) throw new Error('Missing view');
      const bounds = view.scrollDOM.getBoundingClientRect(),
        content = view.contentDOM.getBoundingClientRect(),
        top = bounds.top + view.scrollDOM.clientTop;
      const position = view.posAtCoords({
          x: Math.max(bounds.left + view.scrollDOM.clientLeft + 1, content.left + 1),
          y: top + 4,
        }),
        coordinates = position === null ? null : view.coordsAtPos(position, 1);
      if (position === null || !coordinates) throw new Error('Missing source anchor');
      return { position, top: coordinates.top - top };
    });
    await page.locator('.cm-content').evaluate((element) => {
      const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }).cmTile
        ?.root?.view;
      if (!view) throw new Error('Missing view');
      (view.dispatch as EditorView['dispatch'] & { sourceAnchor?: unknown }).sourceAnchor =
        undefined;
    });
    if (transition.settings) await options(page, transition.settings);
    else {
      await shortcut(page, '/');
      await expect(page.getByRole('button', { name: '源码模式', exact: true })).toHaveAttribute(
        'aria-pressed',
        String(transition.sourceMode),
      );
    }
    const capturedAtDispatch = await page.locator('.cm-content').evaluate((element) => {
      const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }).cmTile
        ?.root?.view;
      const anchor = (
        view?.dispatch as
          | (EditorView['dispatch'] & { sourceAnchor?: { position: number; top: number } })
          | undefined
      )?.sourceAnchor;
      if (!anchor) throw new Error('No layout transition was observed');
      return anchor;
    });
    const anchor = transition.settings ? capturedAtDispatch : (modeAnchor ??= capturedAtDispatch);
    let error = Infinity;
    await expect
      .poll(async () => {
        await afterVisibleFrame(page);
        error = await page.locator('.cm-content').evaluate((element, anchor) => {
          const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } })
              .cmTile?.root?.view,
            coordinates = view?.coordsAtPos(anchor.position, 1);
          return view && coordinates
            ? Math.abs(
                coordinates.top -
                  view.scrollDOM.getBoundingClientRect().top -
                  view.scrollDOM.clientTop -
                  anchor.top,
              )
            : Infinity;
        }, anchor);
        return error;
      })
      .toBeLessThanOrEqual(2);
    samples.push({ transition, beforeAction, anchor, capturedAtDispatch, errorPx: error });
  }
  expect(await source(page)).toBe(original);
  await test.info().attach('formatting-source-anchors', {
    body: JSON.stringify({ samples }),
    contentType: 'application/json',
  });
});

test('same-task toolbar pointer and change retain the pre-change source glyph rather than capturing the new layout', async ({
  editor,
}) => {
  const { page } = editor,
    original =
      Array.from(
        { length: 150 },
        (_, index) =>
          `P${index} ` + 'body words '.repeat(50) + '\ncontinued ' + 'more words '.repeat(50),
      ).join('\n\n') + '\n\nend';
  await selectAllAndType(page, original);
  await options(page, { 正文首行缩进: true });
  const height = await page.locator('.cm-scroller').evaluate((scroller) => scroller.scrollHeight);
  const startingScroll = await page
    .locator('.cm-scroller')
    .evaluate((scroller) => scroller.scrollTop);
  await page.locator('.cm-scroller').hover();
  await page.mouse.wheel(0, height * 0.5 - startingScroll);
  await expect
    .poll(() => page.locator('.cm-scroller').evaluate((scroller) => scroller.scrollTop))
    .toBeGreaterThan(1000);
  await expect
    .poll(() =>
      page
        .locator('.cm-scroller')
        .evaluate((scroller) => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop),
    )
    .toBeGreaterThan(2000);
  await afterVisibleFrame(page);
  await page.locator('.cm-syntax-options summary').click();
  await afterVisibleFrame(page);
  const anchor = await page.locator('.cm-content').evaluate((element) => {
    const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }).cmTile
      ?.root?.view;
    if (!view) throw new Error('Missing view');
    const bounds = view.scrollDOM.getBoundingClientRect(),
      content = view.contentDOM.getBoundingClientRect(),
      top = bounds.top + view.scrollDOM.clientTop;
    const position = view.posAtCoords({
        x: Math.max(bounds.left + view.scrollDOM.clientLeft + 1, content.left + 1),
        y: top + 4,
      }),
      coordinates = position === null ? null : view.coordsAtPos(position, 1);
    if (position === null || !coordinates) throw new Error('Missing source anchor');
    return { position, top: coordinates.top - top };
  });
  await page.getByRole('checkbox', { name: '保留段内单换行', exact: true }).evaluate((node) => {
    node.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    (node as HTMLInputElement).click();
  });
  let error = Infinity;
  try {
    await expect
      .poll(async () => {
        await afterVisibleFrame(page);
        error = await page.locator('.cm-content').evaluate((element, anchor) => {
          const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } })
              .cmTile?.root?.view,
            coordinates = view?.coordsAtPos(anchor.position, 1);
          return view && coordinates
            ? Math.abs(
                coordinates.top -
                  view.scrollDOM.getBoundingClientRect().top -
                  view.scrollDOM.clientTop -
                  anchor.top,
              )
            : Infinity;
        }, anchor);
        return error;
      })
      .toBeLessThanOrEqual(2);
  } finally {
    await test.info().attach('formatting-same-task-anchor', {
      body: JSON.stringify({
        anchor,
        errorPx: error,
        eventsInOneTask: true,
        sourceUnchanged: (await source(page)) === original,
      }),
      contentType: 'application/json',
    });
  }
  const beforeScroll = await page
    .locator('.cm-scroller')
    .evaluate((scroller) => scroller.scrollTop);
  await page.locator('.cm-scroller').hover();
  await page.mouse.wheel(0, 1500);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let frames = 0;
        const next = () => {
          if (++frames >= 10) resolve();
          else requestAnimationFrame(next);
        };
        requestAnimationFrame(next);
      }),
  );
  const afterScroll = await page.locator('.cm-scroller').evaluate((scroller) => scroller.scrollTop);
  expect(afterScroll - beforeScroll).toBeGreaterThan(1000);
  await expect(page.locator('.cm-syntax-options')).toHaveAttribute('open', '');
  await page.getByRole('checkbox', { name: '将 HTML br 显示为换行', exact: true }).uncheck();
  await expect
    .poll(async () => {
      await afterVisibleFrame(page);
      return Math.abs(
        (await page.locator('.cm-scroller').evaluate((scroller) => scroller.scrollTop)) -
          afterScroll,
      );
    })
    .toBeLessThanOrEqual(2);
  const afterNextChoiceScroll = await page
    .locator('.cm-scroller')
    .evaluate((scroller) => scroller.scrollTop);
  await page.locator('.cm-syntax-options summary').click();
  await test.info().attach('formatting-user-scroll', {
    body: JSON.stringify({
      beforeScroll,
      afterScroll,
      difference: afterScroll - beforeScroll,
      trustedWheel: true,
      popoverRemainedOpen: true,
      afterNextChoiceScroll,
      nextChoiceAnchorErrorPx: Math.abs(afterNextChoiceScroll - afterScroll),
    }),
    contentType: 'application/json',
  });
});
