import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, shortcut } from './electron-helpers';
import { diagramChannels } from '../../src/shared/diagram-contracts';
import type { EditorApplication } from './electron-helpers';
test.use({ trace: 'off' });

type Hold = { count: number; release(): void; restore(): void };
type HoldGlobal = typeof globalThis & { __diagramReplyHold: Hold };
async function holdReplies(app: EditorApplication) {
  await app.evaluate(({ ipcMain }, channel) => {
    const original = ipcMain.listeners(channel),
      queued: unknown[][] = [];
    let holding = true;
    ipcMain.removeAllListeners(channel);
    const listener = (...args: unknown[]) => {
      if (holding) {
        queued.push(args);
        state.count++;
      } else for (const handler of original) handler(...args);
    };
    const state: Hold = {
      count: 0,
      release() {
        holding = false;
        for (const args of queued.splice(0)) for (const handler of original) handler(...args);
      },
      restore() {
        state.release();
        ipcMain.removeListener(channel, listener);
        for (const handler of original) ipcMain.on(channel, handler);
      },
    };
    (globalThis as HoldGlobal).__diagramReplyHold = state;
    ipcMain.on(channel, listener);
  }, diagramChannels.response);
  return {
    count: () => app.evaluate(() => (globalThis as HoldGlobal).__diagramReplyHold.count),
    release: () => app.evaluate(() => (globalThis as HoldGlobal).__diagramReplyHold.release()),
    restore: () => app.evaluate(() => (globalThis as HoldGlobal).__diagramReplyHold.restore()),
  };
}
test('Mermaid SVG previews are scoped, duplicate diagrams have unique ids, and ordinary code stays source', async ({
  editor,
}) => {
  const source =
    '```mermaid\nflowchart TD\nA[中文😀]-->B[完成]\n```\n\n```mermaid\nflowchart TD\nA[中文😀]-->B[完成]\n```\n\n```js\nconst x = 1\n```\n\nend';
  await selectAllAndType(editor.page, source);
  await expect(editor.page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(2);
  await expect(editor.page.locator('.cm-diagram-content svg')).toHaveCount(2);
  await expect(editor.page.locator('.cm-diagram-content').first()).toContainText('中文😀');
  const ids = await editor.page
    .locator('.cm-diagram-content [id]')
    .evaluateAll((nodes) => nodes.map((node) => node.id));
  expect(new Set(ids).size).toBe(ids.length);
  await expect(editor.page.locator('.cm-content')).toContainText('const x = 1');
  expect((await editorSnapshot(editor.page)).source).toBe(source);
});
test('single click focuses the preview while double click and Enter restore exact editable source', async ({
  editor,
}) => {
  const { page } = editor,
    source = '```mermaid\nflowchart TD\nA[Alpha]-->B[Beta]\n```\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(1);
  const before = await editorSnapshot(page),
    old = await page.locator('.cm-md-block-diagram').elementHandle();
  if (!old) throw new Error('Diagram missing');
  await page.locator('.cm-diagram').click();
  expect(await editorSnapshot(page)).toEqual(before);
  await expect(page.locator('.cm-diagram')).toHaveCount(1);
  await page.locator('.cm-diagram').dblclick();
  await expect(page.locator('.cm-diagram')).toHaveCount(0);
  await expect(page.locator('.cm-content')).toContainText('```mermaid');
  await shortcut(page, 'End');
  await expect(page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(1);
  await page.locator('.cm-md-block-diagram').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.cm-diagram')).toHaveCount(0);
  expect((await editorSnapshot(page)).source).toBe(source);
  const snapshot = await editorSnapshot(page);
  await old.evaluate((node) => node.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  expect(await editorSnapshot(page)).toEqual(snapshot);
  await old.dispose();
});
test('invalid diagrams show a bounded error and source mode preserves complete literal Markdown', async ({
  editor,
}) => {
  const { page } = editor,
    source = '```mermaid\nflowchart TD\nA[broken\n```\n\nend';
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-diagram[data-diagram-status="error"]')).toHaveCount(1);
  await expect(page.locator('.cm-diagram-status')).toContainText('图表错误');
  await shortcut(page, '/');
  await expect(page.locator('.cm-diagram')).toHaveCount(0);
  expect((await editorSnapshot(page)).source).toBe(source);
  await shortcut(page, '/');
  await expect(page.locator('.cm-diagram[data-diagram-status="error"]')).toHaveCount(1);
});

test('twelve warm ordinary diagram edits reach matching SVG within 300ms of trusted input', async ({
  editor,
}) => {
  const { page } = editor;
  await selectAllAndType(page, '```mermaid\nflowchart TD\nA[Initial]-->B[Done]\n```\n\nend');
  await expect(page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(1);
  let label = 'Initial';
  const samples: Array<{ elapsed: number; trusted: boolean; eventType: string }> = [];
  try {
    for (let index = 0; index < 12; index++) {
      await page.locator('.cm-diagram').dblclick();
      await shortcut(page, 'Home');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Home');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      for (let char = 0; char < label.length; char++) await page.keyboard.press('Shift+ArrowRight');
      const before = await editorSnapshot(page),
        range = before.ranges[0]!;
      expect(
        before.source.slice(Math.min(range.anchor, range.head), Math.max(range.anchor, range.head)),
      ).toBe(label);
      const next = `Label${index}`,
        watch = await page.evaluateHandle((expected) => {
          let start = 0,
            trusted = false,
            eventType = '';
          const context = (
            document.querySelector('.cm-content') as HTMLElement & { editContext?: EventTarget }
          ).editContext;
          const input = (event: Event) => {
            if (!Number.isFinite(event.timeStamp) || event.timeStamp <= 0)
              throw new Error('Native text edit timestamp is unavailable');
            start = event.timeStamp;
            trusted = event.isTrusted;
            eventType = event.type;
          };
          document.addEventListener('input', input, true);
          context?.addEventListener('textupdate', input);
          let resolve!: (sample: { elapsed: number; trusted: boolean; eventType: string }) => void;
          const promise = new Promise<{ elapsed: number; trusted: boolean; eventType: string }>(
            (done) => {
              resolve = done;
            },
          );
          const observer = new MutationObserver(() => {
            const graph = Array.from(
              document.querySelectorAll<HTMLElement>('.cm-diagram[data-diagram-status="ready"]'),
            ).find((node) => node.dataset.diagramCode?.includes(`A[${expected}]`));
            if (!start || !graph?.querySelector('svg')?.textContent?.includes(expected)) return;
            observer.disconnect();
            document.removeEventListener('input', input, true);
            context?.removeEventListener('textupdate', input);
            resolve({ elapsed: performance.now() - start, trusted, eventType });
          });
          observer.observe(document.querySelector('.cm-editor')!, {
            childList: true,
            subtree: true,
          });
          return {
            promise,
            dispose() {
              observer.disconnect();
              document.removeEventListener('input', input, true);
              context?.removeEventListener('textupdate', input);
            },
          };
        }, next);
      try {
        await page.keyboard.insertText(next);
        await shortcut(page, 'End');
        await expect(page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(1);
        const sample = await watch.evaluate((watch) => watch.promise);
        samples.push(sample);
        expect(sample.trusted).toBe(true);
        expect(sample.elapsed).toBeGreaterThanOrEqual(0);
        expect(['input', 'textupdate']).toContain(sample.eventType);
        expect(sample.elapsed).toBeLessThan(300);
      } finally {
        await watch.evaluate((watch) => watch.dispose());
        await watch.dispose();
      }
      label = next;
    }
  } finally {
    await test.info().attach('diagram-edit-to-svg', {
      body: JSON.stringify({
        samples,
        max: Math.max(...samples.map((sample) => sample.elapsed)),
        coldLoadIncluded: false,
      }),
      contentType: 'application/json',
    });
  }
});

test('a completed asynchronous reply waits for synthetic composition commit before changing diagram DOM', async ({
  editor,
}) => {
  const { page, app } = editor,
    hold = await holdReplies(app),
    source = '```mermaid\nflowchart TD\nA[Pending]-->B[Done]\n```\n\nend';
  const cdp = await page.context().newCDPSession(page);
  try {
    await selectAllAndType(page, source);
    await expect.poll(hold.count).toBe(1);
    await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
    await hold.release();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    await expect(page.locator('.cm-diagram[data-diagram-status="pending"]')).toHaveCount(1);
    await expect(page.locator('.cm-diagram svg')).toHaveCount(0);
    await cdp.send('Input.insertText', { text: '中' });
    await expect(page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(1);
    expect((await editorSnapshot(page)).source).toBe(source + '中');
    await test.info().attach('diagram-composition-scope', {
      body: JSON.stringify({
        nativeOsImeAcceptance: false,
        method: 'Chromium CDP with held genuine service reply',
        committedWithoutFurtherKey: true,
      }),
      contentType: 'application/json',
    });
  } finally {
    await hold.restore();
    await cdp.detach();
  }
});

test('old asynchronous output cannot overwrite replacement source at the same document range', async ({
  editor,
}) => {
  const { page, app } = editor,
    hold = await holdReplies(app),
    first = '```mermaid\nflowchart TD\nA[OLD]-->B[Done]\n```\n\nend',
    second = first.replace('OLD', 'NEW');
  try {
    await selectAllAndType(page, first);
    await expect.poll(hold.count).toBe(1);
    await selectAllAndType(page, second);
    await hold.release();
    await expect(page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(1);
    await expect(page.locator('.cm-diagram svg')).toContainText('NEW');
    await expect(page.locator('.cm-diagram svg')).not.toContainText('OLD');
    expect((await editorSnapshot(page)).source).toBe(second);
  } finally {
    await hold.restore();
  }
});

test('a pending old tab reply cannot enter a different document and both tabs retain literal source', async ({
  editor,
}) => {
  const { page, app } = editor,
    hold = await holdReplies(app),
    first = '```mermaid\nflowchart TD\nA[First]-->B[Done]\n```\n\nend',
    second = first.replace('First', 'Second');
  try {
    await selectAllAndType(page, first);
    await expect.poll(hold.count).toBe(1);
    await page.getByRole('button', { name: '新建', exact: true }).click();
    await selectAllAndType(page, second);
    await hold.release();
    await expect(page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(1);
    await expect(page.locator('.cm-diagram svg')).toContainText('Second');
    expect((await editorSnapshot(page)).source).toBe(second);
    await page.getByRole('tab').first().click();
    await expect(page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(1);
    await expect(page.locator('.cm-diagram svg')).toContainText('First');
    expect((await editorSnapshot(page)).source).toBe(first);
  } finally {
    await hold.restore();
  }
});

test('all seven required families mount readable SVG previews in the editor', async ({
  editor,
}) => {
  const fixtures = [
    ['flowchart', 'flowchart TD\nA[中文😀]-->B[完成]', '中文'],
    ['sequence', 'sequenceDiagram\nAlice->>Bob: Hello', 'Hello'],
    ['class', 'classDiagram\nAnimal <|-- Dog', 'Animal'],
    ['state', 'stateDiagram-v2\n[*]-->Ready\nReady-->[*]', 'Ready'],
    [
      'gantt',
      'gantt\n title Demo\n dateFormat YYYY-MM-DD\n section Work\n Task :a1,2026-10-19,2d',
      'Task',
    ],
    ['pie', 'pie title Demo\n "中文" : 4\n "Other" : 6', '中文'],
    ['zenuml', 'zenuml\nAlice->Bob: Hello', 'Hello'],
  ];
  for (const [name, code, label] of fixtures) {
    const source = '```mermaid\n' + code + '\n```\n\nend';
    await editor.page.locator('.cm-content').focus();
    await shortcut(editor.page, 'A');
    await editor.page.keyboard.insertText(source);
    expect((await editorSnapshot(editor.page)).source).toBe(source);
    await expect(editor.page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(1);
    await expect(editor.page.locator('.cm-diagram-content > svg')).toContainText(label!);
    expect((await editorSnapshot(editor.page)).source).toBe(source);
    await test.info().attach(`diagram-${name}`, {
      body: await editor.page.locator('.cm-diagram').screenshot(),
      contentType: 'image/png',
    });
  }
});
