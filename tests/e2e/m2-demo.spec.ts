import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { afterVisibleFrame, setDialogs, shortcut } from './electron-helpers';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';

test.use({ trace: 'off' });
test('complete Typilex M2 demo renders in one view, edits and undoes, switches modes and preserves every saved byte', async ({
  editor,
}) => {
  test.setTimeout(180000);
  const { page, app, directory } = editor;
  const bytes = await readFile(resolve('tests/fixtures/m2-demo.md')),
    source = bytes.toString('utf8');
  const original = join(directory, 'demo.md'),
    copy = join(directory, 'demo-copy.md');
  await mkdir(join(directory, 'assets'));
  await copyFile(resolve('tests/fixtures/assets/seed.svg'), join(directory, 'assets/seed.svg'));
  await copyFile(resolve('tests/fixtures/m2-demo.md'), original);
  await setDialogs(app, { openPaths: [original] });
  await shortcut(page, 'O');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('demo.md');
  await shortcut(page, 'End');
  expect((await editorSnapshot(page)).source).toBe(source);
  // Wait for CodeMirror's deferred end-of-document scroll before returning to the top.
  await expect(page.locator('.cm-content')).toContainText('仍然可以继续书写');
  await afterVisibleFrame(page);
  const viewport = await page.locator('.cm-scroller').boundingBox();
  if (!viewport) throw Error('No visible document');
  await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
  await page.mouse.wheel(0, -100000);
  await expect.poll(() => page.locator('.cm-scroller').evaluate((el) => el.scrollTop)).toBe(0);
  await afterVisibleFrame(page);
  await expect(page.locator('.cm-md-block-metadata')).toContainText('Typilex');
  const links = page.locator('.cm-md-toc-link');
  await expect(links).toHaveCount(18);
  const anchors = await links.evaluateAll((nodes) =>
    nodes.map((node) => (node as HTMLElement).dataset.headingAnchor),
  );
  expect(new Set(anchors).size).toBe(18);
  expect(anchors).toContain('重复标题-1');
  const diagrams = new Set<string>(),
    math = new Set<string>(),
    images = new Set<string>(),
    tables = new Set<string>(),
    callouts = new Set<string>();
  const scrollBounds = await page.locator('.cm-scroller').boundingBox();
  if (!scrollBounds) throw new Error('Missing visible editor scroller');
  await page.mouse.move(
    scrollBounds.x + scrollBounds.width / 2,
    scrollBounds.y + scrollBounds.height / 2,
  );
  const traversal: Array<{ top: number; height: number; viewport: number }> = [];
  let bottom = 0;
  for (let step = 0; step < 100; step++) {
    await afterVisibleFrame(page);
    await expect
      .poll(() =>
        page.locator('.cm-content').evaluate((element) => {
          const scroller = element
            .closest('.cm-editor')!
            .querySelector('.cm-scroller')!
            .getBoundingClientRect();
          return [
            ...element.querySelectorAll<HTMLElement>(
              '[data-math-status="pending"],[data-diagram-status="pending"]',
            ),
          ].some((node) => {
            const rect = node.getBoundingClientRect();
            return rect.top < scroller.bottom && rect.bottom > scroller.top;
          });
        }),
      )
      .toBe(false);
    const observed = await page.locator('.cm-content').evaluate((element) => ({
      errors: [
        ...element.querySelectorAll<HTMLElement>(
          '[data-math-status="error"],[data-diagram-status="error"]',
        ),
      ].map((node) => node.textContent),
      diagrams: [
        ...element.querySelectorAll<HTMLElement>('.cm-diagram[data-diagram-status="ready"]'),
      ].map((node) => node.dataset.diagramCode!),
      math: [...element.querySelectorAll<HTMLElement>('.cm-math[data-math-status="ready"]')].map(
        (node) => node.dataset.mathTex!,
      ),
      images: [...element.querySelectorAll<HTMLImageElement>('.cm-image img')]
        .filter((node) => node.naturalWidth === 480)
        .map((node) => node.alt),
      tables: [...element.querySelectorAll<HTMLElement>('.cm-md-table')].map(
        (node) => node.textContent!,
      ),
      callouts: [...element.querySelectorAll<HTMLElement>('.cm-md-callout')].map(
        (node) => node.dataset.calloutType!,
      ),
    }));
    expect(observed.errors).toEqual([]);
    for (const value of observed.diagrams) diagrams.add(value);
    for (const value of observed.math) math.add(value);
    for (const value of observed.images) images.add(value);
    for (const value of observed.tables) tables.add(value);
    for (const value of observed.callouts) callouts.add(value);
    const scroll = await page.locator('.cm-scroller').evaluate((element) => ({
      top: element.scrollTop,
      height: element.scrollHeight,
      viewport: element.clientHeight,
    }));
    traversal.push(scroll);
    const atBottom = scroll.top + scroll.viewport >= scroll.height - 2;
    bottom = atBottom ? bottom + 1 : 0;
    if (bottom === 2) break;
    await page.mouse.wheel(0, Math.max(350, scroll.viewport * 0.6));
  }
  await test.info().attach('demo-traversal', {
    body: JSON.stringify(
      {
        traversal,
        diagrams: [...diagrams],
        math: [...math],
        images: [...images],
        tables: [...tables],
        callouts: [...callouts],
      },
      null,
      2,
    ),
    contentType: 'application/json',
  });
  expect(bottom).toBe(2);
  expect(diagrams.size).toBe(7);
  expect(math.size).toBe(6);
  expect(images.size).toBe(3);
  expect(images.has('HTML 形式的本地图片')).toBe(true);
  expect(tables.size).toBe(2);
  expect([...callouts].sort()).toEqual(['CAUTION', 'IMPORTANT', 'NOTE', 'TIP', 'WARNING']);
  expect((await editorSnapshot(page)).source).toBe(source);
  await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
  const before = await editorSnapshot(page);
  await shortcut(page, '/');
  await shortcut(page, '/');
  expect(await editorSnapshot(page)).toEqual(before);
  await page.locator('.cm-content').focus();
  await shortcut(page, 'End');
  await page.keyboard.insertText('集成检查追加中文 😀');
  await expect
    .poll(async () => (await editorSnapshot(page)).source)
    .toBe(source + '集成检查追加中文 😀');
  await shortcut(page, 'Z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source);
  await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
  await setDialogs(app, { savePath: copy });
  await shortcut(page, 'Shift+S');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('demo-copy.md');
  expect(await readFile(original)).toEqual(bytes);
  expect(await readFile(copy)).toEqual(bytes);
  await shortcut(page, 'W');
  await setDialogs(app, { openPaths: [copy] });
  await shortcut(page, 'O');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('demo-copy.md');
  expect((await editorSnapshot(page)).source).toBe(source);
  await test.info().attach('complete-demo-observation', {
    body: JSON.stringify(
      {
        sha256: createHash('sha256').update(bytes).digest('hex'),
        bytes: bytes.length,
        headings: anchors.length,
        diagrams: [...diagrams].map((code) => code.split('\n')[0]),
        math: [...math],
        images: [...images],
        tables: tables.size,
        callouts: [...callouts],
        savedBytesEqual: true,
        reopenedSourceEqual: true,
        nativeOsImeAcceptance: false,
      },
      null,
      2,
    ),
    contentType: 'application/json',
  });
});
