import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { protectClipboard } from './clipboard-guardian';
import {
  activeTab,
  afterVisibleFrame,
  expectDirty,
  finishDesktopTrace,
  selectAllAndType,
  setDialogs,
  shortcut,
  type RunningEditor,
} from './electron-helpers';
import { launchNativeEditor as launchEditor } from './native-electron';

test.describe.configure({ timeout: 60_000 });
test.use({ trace: 'off' });
let editor: RunningEditor;

test.beforeEach(async () => {
  editor = await launchEditor();
  await editor.app.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
});

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  if (editor && !editor.page.isClosed()) {
    await editor.page.screenshot({ path: testInfo.outputPath('m1-editor.png'), fullPage: true });
  }
  try {
    if (editor) await finishDesktopTrace(editor, testInfo);
  } finally {
    await editor?.close();
  }
});

async function mode(page: Page, value: 'source' | 'preview'): Promise<void> {
  const workspace = page.locator('.workspace');
  const previous = await workspace.getAttribute('data-mode');
  if (previous !== value) await page.getByRole('button', { name: '源码模式', exact: true }).click();
  await expect(workspace).toHaveAttribute('data-mode', value);
}

// All callers use tiny fixtures; every source line is in the CM DOM. Saving is
// checked independently through the disk pipeline, not through DOM text alone.
async function sourceText(page: Page): Promise<string> {
  await mode(page, 'source');
  return page.locator('.cm-content .cm-line').evaluateAll((lines) =>
    lines
      .map((line) => {
        const source = line.cloneNode(true) as Element;
        source.querySelectorAll('.cm-placeholder').forEach((placeholder) => placeholder.remove());
        return source.textContent ?? '';
      })
      .join('\n'),
  );
}

async function focusEditor(page: Page): Promise<void> {
  await page.locator('.cm-content').focus();
}

async function textPoint(locator: Locator, offset: number): Promise<{ x: number; y: number }> {
  return locator.evaluate((element, expectedOffset) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let remaining = expectedOffset;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (remaining < length) {
        const range = document.createRange();
        range.setStart(node, remaining);
        range.setEnd(node, remaining + 1);
        const rect = range.getBoundingClientRect();
        return { x: rect.left + 1, y: rect.top + rect.height / 2 };
      }
      remaining -= length;
    }
    throw new Error('No fixture character at the requested pointer offset');
  }, offset);
}

test('new documents start in live preview and source toggle preserves saved bytes and dirty state', async () => {
  const { page, app, directory } = editor;
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'preview');
  const text = '# 标题\n\n**粗体** 和 *斜体*、~~删除~~、`code`\n\n> 引用\n\n尾';
  await mode(page, 'source');
  await selectAllAndType(page, text);
  await shortcut(page, 'End');
  const path = join(directory, 'm1-preserved 中文.md');
  await setDialogs(app, { savePath: path });
  await shortcut(page, 'S');
  await expectDirty(page, false);
  for (let i = 0; i < 4; i += 1) {
    await mode(page, 'preview');
    await expect(page.locator('.cm-content')).toContainText('标题');
    await expect(page.locator('.cm-content')).not.toContainText('# 标题');
    await expectDirty(page, false);
    expect(await sourceText(page)).toBe(text);
    await expectDirty(page, false);
  }
  await shortcut(page, 'S');
  expect(await readFile(path, 'utf8')).toBe(text);
  await expect(activeTab(page)).toContainText('m1-preserved 中文.md');
});

test('moving to a rendered heading restores editable source and preserves the original text', async () => {
  const { page } = editor;
  const text = '# 标题\n\n**粗体** 后\n\n尾';
  await mode(page, 'source');
  await selectAllAndType(page, text);
  await shortcut(page, 'End');
  await mode(page, 'preview');
  await expect(page.locator('.cm-content')).not.toContainText('# 标题');
  await focusEditor(page);
  await shortcut(page, 'Home');
  await expect(page.locator('.cm-content')).toContainText('# 标题');
  await page.keyboard.press('End');
  await page.keyboard.insertText('新');
  expect(await sourceText(page)).toBe('# 标题新\n\n**粗体** 后\n\n尾');
  await focusEditor(page);
  await shortcut(page, 'Z');
  expect(await sourceText(page)).toBe(text);
});

test('single-line block source preserves its line box without artificial empty lines', async () => {
  const { page } = editor;
  const samples: Array<{ marker: string; heightDelta: number; followingTextDelta: number }> = [];
  for (const marker of ['#', '##', '###', '####', '#####', '######', '>', '-']) {
    const text = `${marker} Single line\n\nbody\n\nend`;
    await mode(page, 'source');
    await selectAllAndType(page, text);
    await shortcut(page, 'End');
    await mode(page, 'preview');
    await afterVisibleFrame(page);
    await expect(page.locator('.cm-md-block')).toHaveCount(1);
    await expect(page.locator('.cm-content > .cm-line')).toHaveCount(4);
    const block = await page.locator('.cm-md-block').boundingBox();
    const body = await page
      .locator('.cm-line')
      .filter({ hasText: /^body$/ })
      .boundingBox();
    if (!block || !body) throw new Error('Missing visible fixture geometry');
    await focusEditor(page);
    await shortcut(page, 'Home');
    await afterVisibleFrame(page);
    const source = await page
      .locator('.cm-line')
      .filter({ hasText: text.split('\n')[0] })
      .boundingBox();
    const after = await page
      .locator('.cm-line')
      .filter({ hasText: /^body$/ })
      .boundingBox();
    if (!source || !after) throw new Error('Source entry lost the fixture geometry');
    const sample = {
      marker,
      heightDelta: Math.abs(source.height - block.height),
      followingTextDelta: Math.abs(after.y - body.y),
    };
    samples.push(sample);
    expect(sample.heightDelta, `${marker}: source line box`).toBeLessThanOrEqual(2);
    expect(sample.followingTextDelta, `${marker}: following text`).toBeLessThanOrEqual(2);
    expect(await sourceText(page)).toBe(text);
  }
  await test.info().attach('block-source-layout', {
    body: Buffer.from(JSON.stringify(samples, null, 2)),
    contentType: 'application/json',
  });
});

test('clicking block widgets exposes their own source while neighboring units remain rendered', async () => {
  const { page } = editor;
  const text = '# 标题\n\n> 引用\n\n- 项甲\n- 项乙\n\n尾';
  await mode(page, 'source');
  await selectAllAndType(page, text);
  await shortcut(page, 'End');
  await mode(page, 'preview');
  const heading = page.locator('.cm-md-block[data-live-preview-kind="heading"]');
  await expect(heading).toHaveCount(1);
  await heading.click();
  await expect(page.locator('.cm-content')).toContainText('# 标题');
  await expect(page.locator('.cm-md-block[data-live-preview-kind="quote"]')).toHaveCount(1);
  await focusEditor(page);
  await shortcut(page, 'End');
  const listItems = page.locator('.cm-md-block[data-live-preview-kind="list-item"]');
  await expect(listItems).toHaveCount(2);
  await listItems.filter({ hasText: '项乙' }).click();
  await expect(page.locator('.cm-content')).toContainText('- 项乙');
  await expect(page.locator('.cm-content')).not.toContainText('- 项甲');
  await expect(listItems).toHaveCount(1);
  expect(await sourceText(page)).toBe(text);
});

test('synthetic IME replacement freezes heading geometry until composition commits', async () => {
  const { page } = editor;
  const text = '# Heading\n\nbody\n\nend';
  await mode(page, 'source');
  await selectAllAndType(page, text);
  await shortcut(page, 'Home');
  await mode(page, 'preview');
  await focusEditor(page);
  await page.keyboard.press('Shift+End');
  await afterVisibleFrame(page);
  const before = await page.locator('.cm-line').first().boundingBox();
  if (!before) throw new Error('Missing focused heading');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'a', selectionStart: 1, selectionEnd: 1 });
  await expect(page.locator('.cm-line').first()).toHaveText('a');
  await afterVisibleFrame(page);
  const during = await page.locator('.cm-line').first().boundingBox();
  if (!during) throw new Error('Missing composing source');
  expect(Math.abs(during.height - before.height)).toBeLessThanOrEqual(2);
  await cdp.send('Input.insertText', { text: '中' });
  await expect(page.locator('.cm-md-source-heading-1')).toHaveCount(0);
  expect(await sourceText(page)).toBe('中\n\nbody\n\nend');
  await test.info().attach('synthetic-heading-composition', {
    body: Buffer.from(JSON.stringify({ nativeOsImeAcceptance: false, before, during }, null, 2)),
    contentType: 'application/json',
  });
});

test('inactive inline forms expose semantic DOM marks and keep the source unchanged', async () => {
  const { page } = editor;
  const text = '**粗体** *斜体* ~~删除~~ `code` [名称](https://example.com)\n\n尾';
  await mode(page, 'source');
  await selectAllAndType(page, text);
  await shortcut(page, 'End');
  await mode(page, 'preview');
  for (const [style, content] of [
    ['strong', '粗体'],
    ['emphasis', '斜体'],
    ['strike', '删除'],
    ['code', 'code'],
    ['link', '名称'],
  ]) {
    await expect(page.locator(`.cm-md-${style}`)).toContainText(content!);
  }
  await expect(page.locator('.cm-content')).not.toContainText('https://example.com');
  expect(await sourceText(page)).toBe(text);
});

test('nested block previews retain heading, quote, and hr semantics inside their editing units', async () => {
  const { page } = editor;
  const text = '- ## 嵌套标题\n\n- > 嵌套引用\n\n- 引子\n\n  ---\n\n> ### 引用标题\n\n尾';
  await mode(page, 'source');
  await selectAllAndType(page, text);
  await shortcut(page, 'End');
  await mode(page, 'preview');
  const lists = page.locator('.cm-md-block[data-live-preview-kind="list-item"]');
  await expect(lists.locator('h2')).toContainText('嵌套标题');
  await expect(lists.locator('.cm-md-nested-quote')).toContainText('嵌套引用');
  await expect(lists.locator('hr')).toHaveCount(1);
  await expect(page.locator('.cm-md-block[data-live-preview-kind="heading"] h3')).toContainText(
    '引用标题',
  );
  expect(await sourceText(page)).toBe(text);
});

test('clicking mapped heading text after an emoji inserts at the original UTF-16 position', async () => {
  const { page } = editor;
  await mode(page, 'source');
  await selectAllAndType(page, '# A😀BC\n\n尾');
  await shortcut(page, 'End');
  await mode(page, 'preview');
  const run = page.locator(
    '.cm-md-block[data-live-preview-kind="heading"] [data-source-relative-from]',
  );
  const point = await run.evaluate((element) => {
    const text = element.firstChild;
    if (!text) throw new Error('Missing mapped text node');
    const range = document.createRange();
    range.setStart(text, 3);
    range.setEnd(text, 4);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + 1, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('.cm-content')).toContainText('# A😀BC');
  await page.keyboard.insertText('X');
  expect(await sourceText(page)).toBe('# A😀XBC\n\n尾');
});

test('ArrowRight enters a block from its preceding newline without skipping its source', async () => {
  const { page } = editor;
  await mode(page, 'source');
  await selectAllAndType(page, 'before\n\n# Heading\n\nafter');
  await shortcut(page, 'Home');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowDown');
  await mode(page, 'preview');
  await expect(page.locator('.cm-md-block[data-live-preview-kind="heading"]')).toHaveCount(1);
  await focusEditor(page);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.cm-content')).toContainText('# Heading');
  await page.keyboard.insertText('X');
  expect(await sourceText(page)).toBe('before\n\nX# Heading\n\nafter');
});

for (const block of [
  { kind: 'heading', source: '# Heading' },
  { kind: 'list-item', source: '- Item' },
] as const) {
  for (const key of ['ArrowLeft', 'ArrowUp', 'ArrowDown', 'Backspace', 'Delete'] as const) {
    test(`${key} reaches ${block.kind} source without deleting a boundary or skipping the block`, async () => {
      const { page } = editor;
      const text = `before\n\n${block.source}\n\nafter`;
      const forward = key === 'ArrowDown' || key === 'Delete';
      await mode(page, 'source');
      await selectAllAndType(page, text);
      if (forward) {
        await shortcut(page, 'Home');
        await page.keyboard.press('End');
        await page.keyboard.press('ArrowDown');
      } else {
        await shortcut(page, 'End');
        await page.keyboard.press('Home');
        await page.keyboard.press('ArrowUp');
      }
      await mode(page, 'preview');
      const widget = page.locator(`.cm-md-block[data-live-preview-kind="${block.kind}"]`);
      await expect(widget).toHaveCount(1);
      await focusEditor(page);
      await page.keyboard.press(key);
      await expect(widget).toHaveCount(0);
      await expect(page.locator('.cm-content')).toContainText(block.source);
      // Deletion keys first enter the source boundary. They must not remove the
      // newline or any character from the replaced block on that first key.
      expect(await sourceText(page)).toBe(text);
      await focusEditor(page);
      await page.keyboard.insertText('X');
      const editedBlock = forward ? `X${block.source}` : `${block.source}X`;
      expect(await sourceText(page)).toBe(`before\n\n${editedBlock}\n\nafter`);
      await focusEditor(page);
      await shortcut(page, 'Z');
      expect(await sourceText(page)).toBe(text);
    });
  }
}

test('a reverse selection across block widgets copies the exact source and remains editable', async () => {
  const { page } = editor;
  const clipboard = await protectClipboard();
  const text = '# 标题\n\n**粗体** 和😀\n\n> 引用\n\n尾';
  try {
    await clipboard.seed();
    await expect.poll(() => clipboard.readText()).toBe('MyEditor controlled test clipboard');
    await mode(page, 'source');
    await selectAllAndType(page, text);
    await shortcut(page, 'End');
    await mode(page, 'preview');
    await focusEditor(page);
    await shortcut(page, 'Shift+Home');
    await shortcut(page, 'C');
    await expect.poll(() => clipboard.readText()).toBe(text);
    await mode(page, 'source');
    await focusEditor(page);
    await page.keyboard.insertText('替换');
    expect(await sourceText(page)).toBe('替换');
    await focusEditor(page);
    await shortcut(page, 'Z');
    expect(await sourceText(page)).toBe(text);
  } finally {
    await clipboard.restore();
  }
});

test('reverse selection survives both mode changes and replacement edits the exact original range', async () => {
  const { page } = editor;
  const text = 'a **粗体** z\n\n# 标题\n\nend';
  await mode(page, 'source');
  await selectAllAndType(page, text);
  await shortcut(page, 'Home');
  for (let i = 0; i < 6; i += 1) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await mode(page, 'preview');
  await expect(page.locator('.cm-content')).toContainText('**粗体**');
  await mode(page, 'source');
  await focusEditor(page);
  await page.keyboard.insertText('替换');
  expect(await sourceText(page)).toBe('a **替换** z\n\n# 标题\n\nend');
  await focusEditor(page);
  await shortcut(page, 'Z');
  expect(await sourceText(page)).toBe(text);
});

test('two native pointer cursors both reveal their syntax and survive mode changes', async () => {
  const { page } = editor;
  const text = '**甲**\n\n*乙*\n\n尾';
  await mode(page, 'source');
  await selectAllAndType(page, text);
  for (const [lineText, offset, append] of [
    ['**甲**', 2, false],
    ['*乙*', 1, true],
  ] as const) {
    const point = await page
      .locator('.cm-line')
      .filter({ hasText: lineText })
      .evaluate((line, index) => {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let remaining = index;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const length = node.textContent?.length ?? 0;
          if (remaining < length) {
            const range = document.createRange();
            range.setStart(node, remaining);
            range.setEnd(node, remaining + 1);
            const rect = range.getBoundingClientRect();
            return { x: rect.left + 1, y: rect.top + rect.height / 2 };
          }
          remaining -= length;
        }
        throw new Error('Missing source character');
      }, offset);
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    if (append) await page.keyboard.down(modifier);
    await page.mouse.click(point.x, point.y);
    if (append) await page.keyboard.up(modifier);
  }
  await expect(page.locator('.cm-cursor-secondary')).toHaveCount(1);
  await expect(page.locator('.cm-cursor-secondary')).toBeVisible();
  await mode(page, 'preview');
  await expect(page.locator('.cm-content')).toContainText('**甲**');
  await expect(page.locator('.cm-content')).toContainText('*乙*');
  await mode(page, 'source');
  await focusEditor(page);
  await page.keyboard.insertText('X');
  expect(await sourceText(page)).toBe('**X甲**\n\n*X乙*\n\n尾');
  await focusEditor(page);
  await shortcut(page, 'Z');
  expect(await sourceText(page)).toBe(text);
});

test('Ctrl/Cmd clicking a rendered heading adds its source cursor and preserves the body cursor', async () => {
  const { page } = editor;
  const text = 'alpha body\n\n# Heading\n\nomega body';
  await mode(page, 'source');
  await selectAllAndType(page, text);
  await shortcut(page, 'Home');
  for (let i = 0; i < 5; i += 1) await page.keyboard.press('ArrowRight');
  await mode(page, 'preview');
  const heading = page.locator(
    '.cm-md-block[data-live-preview-kind="heading"] [data-source-relative-from]',
  );
  const point = await textPoint(heading, 3);
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(modifier);
  try {
    await page.mouse.click(point.x, point.y);
  } finally {
    await page.keyboard.up(modifier);
  }
  await page.keyboard.insertText('X');
  expect(await sourceText(page)).toBe('alphaX body\n\n# HeaXding\n\nomega body');
  await focusEditor(page);
  await shortcut(page, 'Z');
  expect(await sourceText(page)).toBe(text);
});

test('dragging from rendered heading text into the following body selects the exact source range', async () => {
  const { page } = editor;
  const text = 'alpha body\n\n# Heading\n\nomega body';
  await mode(page, 'source');
  await selectAllAndType(page, text);
  await shortcut(page, 'End');
  await mode(page, 'preview');
  const heading = page.locator(
    '.cm-md-block[data-live-preview-kind="heading"] [data-source-relative-from]',
  );
  const start = await textPoint(heading, 3);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try {
    // Revealing the source changes heading height. Locate the drag destination
    // after that layout instead of dragging to a stale rendered coordinate.
    await afterVisibleFrame(page);
    const end = await textPoint(page.locator('.cm-line').filter({ hasText: /^omega body$/ }), 5);
    await page.mouse.move(end.x, end.y, { steps: 20 });
  } finally {
    await page.mouse.up();
  }
  await expect
    .poll(() => page.evaluate(() => document.getSelection()?.toString()))
    .toBe('ding\n\nomega');
  await page.keyboard.insertText('X');
  expect(await sourceText(page)).toBe('alpha body\n\n# HeaX body');
  await focusEditor(page);
  await shortcut(page, 'Z');
  expect(await sourceText(page)).toBe(text);
});

test('mode changes do not create document history entries', async () => {
  const { page } = editor;
  const text = '**可撤销**\n\n# 标题\n\nend';
  await mode(page, 'source');
  await selectAllAndType(page, text);
  await shortcut(page, 'End');
  for (let i = 0; i < 3; i += 1) {
    await mode(page, 'preview');
    await mode(page, 'source');
  }
  await focusEditor(page);
  await shortcut(page, 'Z');
  expect(await sourceText(page)).toBe('');
  await expectDirty(page, false);
  await focusEditor(page);
  await shortcut(page, 'Shift+Z');
  expect(await sourceText(page)).toBe(text);
  await expectDirty(page, true);
});

test('ordinary fenced code stays visible inside root, list, and quote containers', async () => {
  const { page } = editor;
  const text = [
    '```js\n# **root**\n```',
    '- ```js\n  # **list**\n  ```',
    '> ```js\n> # **quote**\n> ```',
    'end',
  ].join('\n\n');
  await mode(page, 'source');
  await selectAllAndType(page, text);
  await shortcut(page, 'End');
  await mode(page, 'preview');
  await expect(page.locator('.cm-content')).toContainText('```js');
  await expect(page.locator('.cm-content')).toContainText('# **root**');
  await expect(page.locator('.cm-content')).toContainText('# **list**');
  await expect(page.locator('.cm-content')).toContainText('# **quote**');
  expect(await sourceText(page)).toBe(text);
});

test('mode changes preserve the visible source character in a 100k softly wrapped document', async () => {
  const { page, app, directory } = editor;
  const text = Array.from(
    { length: 400 },
    (_, n) =>
      `# Section ${n}\n\n正文 ${String(n).padStart(3, '0')} · ${'long soft-wrapped 中文😀 '.repeat(13)}\n`,
  ).join('\n');
  expect(text.length).toBeGreaterThan(100_000);
  await mode(page, 'source');
  await selectAllAndType(page, text);
  await shortcut(page, 'Home');
  await afterVisibleFrame(page);
  await page.locator('.cm-scroller').evaluate((scroller) => {
    scroller.scrollTop = scroller.scrollHeight / 2;
  });
  await afterVisibleFrame(page);
  const paragraph = await page.locator('.cm-scroller').evaluate((scroller) => {
    const bounds = scroller.getBoundingClientRect();
    const line = Array.from(scroller.querySelectorAll('.cm-line')).find((candidate) => {
      const rect = candidate.getBoundingClientRect();
      return (
        candidate.textContent?.startsWith('正文 ') &&
        rect.top >= bounds.top + 10 &&
        rect.top < bounds.bottom - 100
      );
    });
    if (!line) throw new Error('No visible soft-wrapped paragraph for anchor measurement');
    scroller.scrollTop += line.getBoundingClientRect().top - bounds.top + 54;
    return line.textContent ?? '';
  });
  await afterVisibleFrame(page);
  const anchorSamples: Array<{ mode: string; sourceOffset: number; errorPx: number }> = [];
  const anchor = await page.locator('.cm-scroller').evaluate((scroller, expectedText) => {
    const bounds = scroller.getBoundingClientRect();
    const line = Array.from(scroller.querySelectorAll('.cm-line')).find(
      (candidate) => candidate.textContent === expectedText,
    );
    if (!line) throw new Error('Anchor paragraph was not rendered');
    const point = document.caretPositionFromPoint(
      line.getBoundingClientRect().left + 1,
      bounds.top + scroller.clientTop + 4,
    );
    if (!point || !line.contains(point.offsetNode))
      throw new Error('The viewport anchor is outside the paragraph');
    const prefix = document.createRange();
    prefix.setStart(line, 0);
    prefix.setEnd(point.offsetNode, point.offset);
    const glyph = document.createRange();
    glyph.setStart(point.offsetNode, point.offset);
    if (point.offset >= (point.offsetNode.textContent?.length ?? 0))
      throw new Error('Expected a visible character, not the paragraph end');
    glyph.setEnd(point.offsetNode, point.offset + 1);
    return {
      offset: prefix.toString().length,
      top: glyph.getBoundingClientRect().top - bounds.top - scroller.clientTop,
    };
  }, paragraph);
  for (const value of ['preview', 'source'] as const) {
    expect(anchor.offset).toBeGreaterThan(0);
    await mode(page, value);
    await afterVisibleFrame(page);
    let errorPx = Number.POSITIVE_INFINITY;
    await expect
      .poll(async () => {
        errorPx = await page.locator('.cm-scroller').evaluate(
          (scroller, input) => {
            const line = Array.from(scroller.querySelectorAll('.cm-line')).find(
              (candidate) => candidate.textContent === input.paragraph,
            );
            if (!line) return 100_000;
            const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
            let remaining = input.anchor.offset;
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              const length = node.textContent?.length ?? 0;
              if (remaining < length) {
                const range = document.createRange();
                range.setStart(node, remaining);
                range.setEnd(node, remaining + 1);
                const top =
                  range.getBoundingClientRect().top -
                  scroller.getBoundingClientRect().top -
                  scroller.clientTop;
                return Math.abs(top - input.anchor.top);
              }
              remaining -= length;
            }
            return 100_000;
          },
          { paragraph, anchor },
        );
        return errorPx;
      })
      .toBeLessThanOrEqual(2);
    anchorSamples.push({
      mode: value,
      sourceOffset: text.indexOf(paragraph) + anchor.offset,
      errorPx,
    });
  }
  await test.info().attach('visible-source-anchors', {
    body: JSON.stringify(anchorSamples, null, 2),
    contentType: 'application/json',
  });
  const path = join(directory, 'm1-scroll-source.md');
  await setDialogs(app, { savePath: path });
  await shortcut(page, 'S');
  await expectDirty(page, false);
  expect(await readFile(path, 'utf8')).toBe(text);
});

test('100 distinct syntax samples keep their exact source while toggling and moving the cursor', async () => {
  test.setTimeout(180_000);
  const { page } = editor;
  const patterns = [
    (n: number) => `# 标题 ${n}\n\n正文 **粗体😀${n}** 和 *斜体*。`,
    (n: number) => `标题 ${n}\n===\n\n~~删除线~~`,
    (n: number) => `> 引用 ${n}\n> 第二行\n\n结束`,
    (n: number) => `- 项 ${n}\n  - 子项\n- 第二项`,
    (n: number) => `3. 编号 ${n}\n4. 下一项\n\n尾`,
    (n: number) => `正文 ${n}\n\n---\n\n尾`,
    (n: number) => `链接 ${n} [名称](https://example.com/path) 和 \`**code**\``,
    (n: number) => `\`\`a\`b${n}\`\` 和 \\*转义\\*、***嵌套***`,
    (n: number) => `\`\`\`js\n# **普通代码${n}**\n\`\`\`\n\n尾`,
    (n: number) => `| 名称 | 数值 |\n| --- | --- |\n| ${n} | 😀 |\n\n未完成 **`,
  ];
  for (let n = 0; n < 100; n += 1) {
    const text = patterns[n % patterns.length]!(n);
    await mode(page, 'source');
    await selectAllAndType(page, text);
    await shortcut(page, 'End');
    await mode(page, 'preview');
    await focusEditor(page);
    await shortcut(page, 'Home');
    await shortcut(page, 'End');
    expect(await sourceText(page), `sample ${n}`).toBe(text);
  }
});
