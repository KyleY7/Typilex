import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { selectAllAndType, setDialogs, shortcut } from './electron-helpers';

test.use({ trace: 'off' });

test('outline hierarchy, flat preference and duplicate targets preserve source, undo and mixed EOL bytes', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const source =
    '---\ntitle: metadata\n---\n\n# Alpha **bold**\n\n## Child\n\n### Deep\n\n```md\n# Fake\n```\n\n# Duplicate\n\ntext\n\n# Duplicate\n\nend';
  const bytes = Buffer.from(
    '\uFEFF' + source.replaceAll('\n', '\r\n').replace('text\r\n', 'text\n'),
  );
  const file = join(directory, 'outline mixed.md'),
    copy = join(directory, 'outline copy.md');
  await writeFile(file, bytes);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await page.getByRole('button', { name: '大纲', exact: true }).click();
  const tree = page.getByRole('tree', { name: '文档大纲' });
  await expect(tree).toHaveAttribute('aria-busy', 'false');
  await expect(tree.getByRole('treeitem')).toHaveCount(5);
  await expect(tree.getByRole('treeitem', { name: 'Fake', exact: true })).toHaveCount(0);
  await tree.getByRole('button', { name: '折叠 Alpha bold', exact: true }).click();
  await expect(tree.getByRole('treeitem', { name: 'Child', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '扁平大纲', exact: true }).click();
  await expect(tree.getByRole('treeitem', { name: 'Deep', exact: true })).toHaveAttribute(
    'aria-level',
    '1',
  );
  await page.getByRole('button', { name: '扁平大纲', exact: true }).click();
  await expect(tree.getByRole('treeitem', { name: 'Child', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '展开全部标题', exact: true }).click();
  const duplicate = tree.getByRole('treeitem', { name: 'Duplicate', exact: true }).nth(1);
  await expect(duplicate).toHaveAttribute('data-anchor', 'duplicate-1');
  await duplicate.getByRole('button', { name: '跳转到 Duplicate', exact: true }).click();
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0].head)
    .toBe(source.lastIndexOf('# Duplicate'));
  // Replace an actual heading by a single keyboard edit, then restore it through normal undo.
  await tree.getByRole('button', { name: '跳转到 Alpha bold', exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.insertText('# Changed');
  await expect(tree.getByRole('treeitem', { name: 'Changed', exact: true })).toBeVisible();
  await shortcut(page, 'z');
  await expect(tree.getByRole('treeitem', { name: 'Alpha bold', exact: true })).toBeVisible();
  expect((await editorSnapshot(page)).source).toBe(source);
  await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
  await setDialogs(app, { savePath: copy });
  await shortcut(page, 'Shift+S');
  await expect
    .poll(async () => (await readFile(copy).catch(() => Buffer.alloc(0))).equals(bytes))
    .toBe(true);
  expect(await readFile(file)).toEqual(bytes);
  await page.getByRole('button', { name: '夜间', exact: true }).click();
  await page.screenshot({ path: test.info().outputPath('outline-dark.png') });
  await page.getByRole('button', { name: '白天', exact: true }).click();
  await page.screenshot({ path: test.info().outputPath('outline-light.png') });
});

test('outline activity follows fine scrolling instead of the unchanged caret', async ({
  editor,
}) => {
  const { page } = editor;
  const source = Array.from(
    { length: 160 },
    (_, index) => `# Section ${index}\n\n${'paragraph text\n\n'.repeat(8)}`,
  ).join('');
  await selectAllAndType(page, source);
  await shortcut(page, 'Home');
  await shortcut(page, '/');
  await shortcut(page, 'Shift+O');
  const tree = page.getByRole('tree', { name: '文档大纲' });
  await expect(tree).toHaveAttribute('aria-busy', 'false');
  const initial = (await editorSnapshot(page)).ranges;
  for (const [section, offset] of [
    [6, -18],
    [6, 12],
    [6, 28],
    [6, -18],
    [135, 20],
    [25, 20],
  ]) {
    const headingFrom = source.indexOf(`# Section ${section}\n`);
    await page.locator('.cm-content').evaluate(
      (element, { from, offset }) => {
        const view = (
          element as HTMLElement & {
            cmTile?: {
              root?: {
                view?: { scrollDOM: HTMLElement; lineBlockAt(position: number): { top: number } };
              };
            };
          }
        ).cmTile?.root?.view;
        if (!view) throw Error('View unavailable');
        view.scrollDOM.scrollTop = view.lineBlockAt(from).top + offset;
      },
      { from: headingFrom, offset },
    );
    let expected = '';
    await expect
      .poll(async () => {
        const position = await page.locator('.cm-content').evaluate((element) => {
          const view = (
            element as HTMLElement & {
              cmTile?: {
                root?: {
                  view?: {
                    scrollDOM: HTMLElement;
                    posAtCoords(point: { x: number; y: number }, precise: boolean): number | null;
                  };
                };
              };
            }
          ).cmTile?.root?.view;
          if (!view) throw Error('View unavailable');
          const rect = view.scrollDOM.getBoundingClientRect();
          return view.posAtCoords({ x: rect.left + 50, y: rect.top + 2 }, false);
        });
        if (position === null) return false;
        for (let index = 0; index < 160; index++)
          if (source.indexOf(`# Section ${index}\n`) <= position) expected = `section-${index}`;
        return (
          (await tree
            .locator('[aria-current="location"]')
            .getAttribute('data-anchor', { timeout: 300 })
            .catch(() => null)) === expected
        );
      })
      .toBe(true);
    await expect(tree.locator('[aria-current="location"]')).toBeInViewport({ ratio: 0.95 });
    if (section > 6) expect(expected).toBe(`section-${section}`);
    expect((await editorSnapshot(page)).ranges).toEqual(initial);
  }
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('outline completes an unparsed suffix, virtualizes 1200 headings and supports End navigation', async ({
  editor,
}) => {
  test.setTimeout(120000);
  const { app, page, directory } = editor;
  const source =
    '# First\n\n' +
    'body '.repeat(60000) +
    '\n\n' +
    Array.from({ length: 1200 }, (_, index) => `# Header ${index}\n\ntext\n\n`).join('') +
    '# Last\n\nend';
  const file = join(directory, 'large outline.md');
  await writeFile(file, source);
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  await shortcut(page, 'Shift+O');
  const tree = page.getByRole('tree', { name: '文档大纲' });
  await expect(tree).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('.outline-heading > span')).toHaveText('1202');
  expect(await tree.getByRole('treeitem').count()).toBeLessThan(80);
  await tree.focus();
  await page.keyboard.press('End');
  const last = tree.getByRole('treeitem', { name: 'Last', exact: true });
  await expect(last).toBeVisible();
  await expect(last).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => (await editorSnapshot(page)).ranges[0].head)
    .toBe(source.lastIndexOf('# Last'));
  expect((await editorSnapshot(page)).source).toBe(source);
  await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
});

test('synthetic composition keeps stale outline navigation disabled and a new document drops the old summary', async ({
  editor,
}) => {
  const { page } = editor,
    source = '# First\n\n## Child\n\nend';
  await selectAllAndType(page, source);
  await shortcut(page, 'Shift+O');
  const tree = page.getByRole('tree', { name: '文档大纲' });
  const first = tree.getByRole('button', { name: '跳转到 First', exact: true });
  await expect(first).toBeEnabled();
  await page.locator('.cm-content').focus();
  await shortcut(page, 'End');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
  await expect(first).toBeDisabled();
  const during = await editorSnapshot(page);
  await first.dispatchEvent('click');
  expect(await editorSnapshot(page)).toEqual(during);
  await cdp.send('Input.insertText', { text: '中' });
  await expect(first).toBeEnabled();
  expect((await editorSnapshot(page)).source).toBe(source + '中');
  await cdp.detach();
  await shortcut(page, 'n');
  await selectAllAndType(page, '# New document');
  await expect(tree.getByRole('treeitem', { name: 'New document', exact: true })).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: 'First', exact: true })).toHaveCount(0);
  await test.info().attach('composition-scope', {
    body: JSON.stringify({
      nativeOsImeAcceptance: false,
      method: 'Chromium CDP',
      assertion: 'stale outline disabled, no selection or document mutation by navigation',
    }),
    contentType: 'application/json',
  });
});
