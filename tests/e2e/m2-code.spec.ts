import { test, expect, editorSnapshot, openEditingTools } from './m2-editor-fixture';
import { selectAllAndType, shortcut, setDialogs, type RunningEditor } from './electron-helpers';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
test.use({ trace: 'off' });
test.beforeEach(openEditingTools);

async function languageAssets(name: string, editor: Pick<RunningEditor, 'app'>): Promise<string[]> {
  const directory = resolve(process.env.MYEDITOR_BUILD_ROOT ?? 'out', 'renderer/assets'),
    files = await readdir(directory),
    result: string[] = [];
  for (const file of files.filter((file) => file.endsWith('.js.map'))) {
    const map = JSON.parse(await readFile(join(directory, file), 'utf8')) as { sources: string[] };
    if (
      map.sources.some((source) =>
        source.replaceAll('\\', '/').includes(`/node_modules/@codemirror/${name}/`),
      )
    )
      result.push(file.slice(0, -4));
  }
  expect(result.length).toBeGreaterThan(0);
  for (const file of result) {
    const expected = createHash('sha256')
      .update(await readFile(join(directory, file)))
      .digest('hex');
    const actual = await editor.app.evaluate(async ({ app }, file) => {
      const fs = process.getBuiltinModule('fs/promises') as typeof import('node:fs/promises'),
        path = process.getBuiltinModule('path') as typeof import('node:path'),
        crypto = process.getBuiltinModule('crypto') as typeof import('node:crypto');
      // Native source launch enters out/main/index.js through default_app;
      // process.mainModule belongs to that bootstrap, not our entry module.
      const assets = app.isPackaged
        ? path.join(app.getAppPath(), 'out/renderer/assets')
        : path.resolve(app.getAppPath(), '../renderer/assets');
      const bytes = await fs.readFile(path.join(assets, file));
      return crypto.createHash('sha256').update(bytes).digest('hex');
    }, file);
    expect(actual, `Language metadata must describe the running application's ${file}`).toBe(
      expected,
    );
  }
  return result;
}
const pythonKeyword = (page: Parameters<typeof editorSnapshot>[0]) =>
  page.locator('.cm-code-line span').filter({ hasText: /^def$/ });
type ModuleHold = { count: number; release(): void; restore(): void };
type HoldGlobal = typeof globalThis & { __codeModuleHold: ModuleHold };
async function holdModule(
  editor: { app: import('./electron-helpers').EditorApplication },
  file: string,
) {
  await editor.app.evaluate((_electron, file) => {
    const fs = process.getBuiltinModule('fs/promises') as typeof import('node:fs/promises'),
      original = fs.readFile;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state: ModuleHold = {
      count: 0,
      release,
      restore() {
        release();
        fs.readFile = original;
      },
    };
    (globalThis as HoldGlobal).__codeModuleHold = state;
    fs.readFile = (async (...args: Parameters<typeof fs.readFile>) => {
      const bytes = await original(...args);
      if (
        typeof args[0] === 'string' &&
        args[0].replaceAll('\\', '/').endsWith('/out/renderer/assets/' + file)
      ) {
        state.count++;
        await gate;
      }
      return bytes;
    }) as typeof fs.readFile;
  }, file);
  return {
    count: () => editor.app.evaluate(() => (globalThis as HoldGlobal).__codeModuleHold.count),
    release: () => editor.app.evaluate(() => (globalThis as HoldGlobal).__codeModuleHold.release()),
    restore: () => editor.app.evaluate(() => (globalThis as HoldGlobal).__codeModuleHold.restore()),
  };
}

test('Python and Rust load on demand and real tokens color literal monospace source', async ({
  editor,
}) => {
  const { page } = editor,
    python = await languageAssets('lang-python', editor),
    rust = await languageAssets('lang-rust', editor),
    requests: string[] = [];
  page.context().on('request', (request) => requests.push(request.url()));
  expect(page.context().pages()).toHaveLength(1);
  expect(
    (
      await page.evaluate(() => performance.getEntriesByType('resource').map((entry) => entry.name))
    ).some((url) => [...python, ...rust].some((file) => url.endsWith('/' + file))),
  ).toBe(false);
  const source = '```python\ndef 中文(x):\n    return "😀"\n```\n\nend';
  await selectAllAndType(page, source);
  await expect(pythonKeyword(page)).toHaveCount(1);
  await expect(pythonKeyword(page)).toHaveCSS('color', 'rgb(119, 0, 136)');
  await expect(page.locator('.cm-code-line').filter({ hasText: /^def 中文/ })).toHaveCSS(
    'font-size',
    '15px',
  );
  expect(
    await page
      .locator('.cm-code-line')
      .first()
      .evaluate((node) => getComputedStyle(node).fontFamily),
  ).toContain('Consolas');
  expect(requests.some((url) => python.some((file) => url.endsWith('/' + file)))).toBe(true);
  expect(requests.some((url) => rust.some((file) => url.endsWith('/' + file)))).toBe(false);
  expect((await editorSnapshot(page)).source).toBe(source);
  await page.locator('.cm-content').focus();
  await shortcut(page, 'A');
  const second = '```rust\nfn main() { let 中文 = 42; }\n```\n\nend';
  await page.keyboard.insertText(second);
  await expect(page.locator('.cm-code-line span').filter({ hasText: /^fn$/ })).toHaveCount(1);
  expect(requests.some((url) => rust.some((file) => url.endsWith('/' + file)))).toBe(true);
  expect((await editorSnapshot(page)).source).toBe(second);
  expect(requests.filter((url) => /^https?:/.test(url))).toEqual([]);
  await test.info().attach('lazy-code-requests', {
    body: JSON.stringify({ python, rust, requests }),
    contentType: 'application/json',
  });
});

test('ordinary and unknown fences remain source, including Markdown tokens and indented code', async ({
  editor,
}) => {
  const { page } = editor,
    source =
      '```markdown\n# heading **bold**\n```\n\n```unknown-language-42\n<b>literal</b> **text**\n```\n\n    # indented **code**\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-code-line')).toHaveCount(7);
  await expect(page.locator('.cm-md-block-heading,.cm-md-block-table,.cm-diagram')).toHaveCount(0);
  expect((await editorSnapshot(page)).source).toBe(source);
  await expect(page.locator('.cm-content')).toContainText('<b>literal</b> **text**');
  const marked = page
    .locator('.cm-code-line')
    .filter({ hasText: '# heading **bold**' })
    .locator('span');
  await expect.poll(() => marked.count()).toBeGreaterThan(0);
  expect(
    await marked.evaluateAll((nodes) =>
      nodes.every(
        (node) =>
          getComputedStyle(node).fontWeight === '400' &&
          getComputedStyle(node).fontStyle === 'normal',
      ),
    ),
  ).toBe(true);
});

test('opening fence language completion accepts Enter, cancels Escape, and stays out of code bodies', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, '```py');
  await expect(page.getByRole('option').filter({ hasText: 'Python' })).toBeVisible();
  // Respect CM's documented 75ms completion interaction guard.
  await page.waitForTimeout(100);
  await page.keyboard.press('Enter');
  expect((await editorSnapshot(page)).source).toBe('```python');
  await page.keyboard.press('Escape');
  await page.locator('.cm-content').focus();
  await shortcut(page, 'A');
  await page.keyboard.insertText('```ru');
  await expect(page.getByRole('option').filter({ hasText: 'Rust' })).toBeVisible();
  await page.keyboard.press('Escape');
  expect((await editorSnapshot(page)).source).toBe('```ru');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await selectAllAndType(page, '```js\nconst py\n```\n\nend');
  await expect(page.getByRole('listbox')).toHaveCount(0);
});

test('code settings and line numbers retain source, selection, undo history and each tab preference', async ({
  editor,
}) => {
  const { page } = editor,
    source = '```js\nconst one = 1;\n\nconst two = 2;\n```\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-code-line span').filter({ hasText: /^const$/ })).toHaveCount(2);
  // Make this a distinct user edit under CM's default 500ms history grouping.
  await page.waitForTimeout(600);
  await page.keyboard.insertText('!');
  const before = await editorSnapshot(page);
  await page.getByRole('checkbox', { name: '代码行号', exact: true }).check();
  expect(
    await page
      .locator('[data-code-line-number]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-code-line-number'))),
  ).toEqual(['1', '2', '3']);
  await page.getByRole('checkbox', { name: '代码高亮', exact: true }).uncheck();
  await expect(page.locator('.cm-code-line span').filter({ hasText: /^const$/ })).toHaveCount(0);
  expect(await editorSnapshot(page)).toEqual(before);
  await shortcut(page, 'z');
  expect((await editorSnapshot(page)).source).toBe(source);
  await shortcut(page, '/');
  await expect(page.locator('.cm-code-line').first()).toHaveCSS('line-height', '27.75px');
  await page.getByRole('button', { name: '新建', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: '代码高亮', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '代码行号', exact: true })).not.toBeChecked();
  await page.getByRole('tab').first().click();
  await expect(page.getByRole('checkbox', { name: '代码高亮', exact: true })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: '代码行号', exact: true })).toBeChecked();
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('a late language module waits for synthetic composition commit and then highlights without another key', async ({
  editor,
}) => {
  const { page } = editor,
    assets = await languageAssets('lang-python', editor),
    file = assets[0]!;
  const hold = await holdModule(editor, file);
  const cdp = await page.context().newCDPSession(page),
    source = '```python ' + 'metadata'.repeat(600) + '\ndef 中文(x):\n    return x\n```\n\nend';
  try {
    await selectAllAndType(page, source);
    await expect.poll(hold.count).toBe(1);
    await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
    await expect(page.getByRole('checkbox', { name: '代码高亮', exact: true })).toBeDisabled();
    const response = page.waitForResponse((response) => response.url().endsWith('/' + file));
    await hold.release();
    await (await response).finished();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(pythonKeyword(page)).toHaveCount(0);
    await cdp.send('Input.insertText', { text: '中' });
    await expect(page.getByRole('checkbox', { name: '代码高亮', exact: true })).toBeEnabled();
    await expect(pythonKeyword(page)).toHaveCount(1);
    expect((await editorSnapshot(page)).source).toBe(source + '中');
    await test.info().attach('code-composition-scope', {
      body: JSON.stringify({
        method: 'Chromium CDP with held local language response',
        nativeOsImeAcceptance: false,
      }),
      contentType: 'application/json',
    });
  } finally {
    await hold.restore();
    await cdp.detach();
  }
});

test('code options and both modes preserve BOM and original mixed line endings on Save As', async ({
  editor,
}) => {
  const { page, app, directory } = editor,
    original = Buffer.from('\ufeff```python\r\ndef 中文():\n    return "😀"\r\n```\r\n\r\nend'),
    path = join(directory, 'code-original.md'),
    saved = join(directory, 'code-saved.md');
  await writeFile(path, original);
  await setDialogs(app, { openPaths: [path] });
  await shortcut(page, 'O');
  await expect(page.getByRole('tab', { selected: true })).toContainText('code-original.md');
  await page.getByRole('checkbox', { name: '代码行号', exact: true }).check();
  await page.getByRole('checkbox', { name: '代码高亮', exact: true }).uncheck();
  await shortcut(page, '/');
  await shortcut(page, '/');
  await setDialogs(app, { savePath: saved });
  await shortcut(page, 'Shift+S');
  await expect(page.getByRole('tab', { selected: true })).toContainText('code-saved.md');
  expect(await readFile(saved)).toEqual(original);
});

test('a pending old language cannot enter another tab and disabling highlight survives its completion', async ({
  editor,
}) => {
  const { page } = editor,
    assets = await languageAssets('lang-python', editor),
    hold = await holdModule(editor, assets[0]!);
  const first = '```python\ndef 中文():\n    return 42\n```\n\nfirst end',
    second = '```unknown-language-42\ndef literal():\n    return 1\n```\n\nsecond end';
  try {
    await selectAllAndType(page, first);
    await expect.poll(hold.count).toBe(1);
    await page.getByRole('checkbox', { name: '代码高亮', exact: true }).uncheck();
    await page.getByRole('button', { name: '新建', exact: true }).click();
    await selectAllAndType(page, second);
    await hold.release();
    await expect(page.locator('.cm-code-line span').filter({ hasText: /^def$/ })).toHaveCount(0);
    expect((await editorSnapshot(page)).source).toBe(second);
    await page.getByRole('tab').first().click();
    await expect(page.getByRole('checkbox', { name: '代码高亮', exact: true })).not.toBeChecked();
    await expect(pythonKeyword(page)).toHaveCount(0);
    await page.getByRole('checkbox', { name: '代码高亮', exact: true }).check();
    await expect(pythonKeyword(page)).toHaveCount(1);
    expect((await editorSnapshot(page)).source).toBe(first);
  } finally {
    await hold.restore();
  }
});

test('pointer editing after an emoji uses the exact UTF-16 source position with line numbers visible', async ({
  editor,
}) => {
  const { page } = editor,
    source = '```python\ndef 中文(): return "😀A"\n```\n\nend';
  await selectAllAndType(page, source);
  await expect(pythonKeyword(page)).toHaveCount(1);
  await page.getByRole('checkbox', { name: '代码行号', exact: true }).check();
  const target = await page
    .locator('.cm-code-line')
    .filter({ hasText: /^def 中文/ })
    .evaluate((line) => {
      let offset = line.textContent!.indexOf('A"');
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const length = node.textContent?.length ?? 0;
        if (offset < length) {
          const range = document.createRange();
          range.setStart(node, offset);
          range.setEnd(node, offset + 1);
          const bounds = range.getBoundingClientRect();
          return { x: bounds.left + bounds.width * 0.2, y: bounds.top + bounds.height * 0.5 };
        }
        offset -= length;
      }
      throw new Error('Code glyph missing');
    });
  await page.mouse.click(target.x, target.y);
  expect((await editorSnapshot(page)).ranges).toEqual([
    { anchor: source.indexOf('😀') + 2, head: source.indexOf('😀') + 2 },
  ]);
  await page.keyboard.insertText('Z');
  expect((await editorSnapshot(page)).source).toBe(source.replace('😀A', '😀ZA'));
});
