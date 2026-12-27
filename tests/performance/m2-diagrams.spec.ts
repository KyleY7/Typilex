import { test, expect, editorSnapshot } from '../e2e/m2-editor-fixture';
import { shortcut } from '../e2e/electron-helpers';
test.use({ trace: 'off' });

test('standard 50 node 100 edge flowchart: twelve trusted edits to matching validated SVG below 300ms', async ({
  editor,
}) => {
  const { page } = editor;
  const nodes = Array.from(
    { length: 50 },
    (_, index) => `A${index}[${index ? 'Node' + index : 'Initial'}]`,
  );
  const edges = [
    ...Array.from({ length: 49 }, (_, index) => `A${index}-->A${index + 1}`),
    ...Array.from({ length: 48 }, (_, index) => `A${index}-->A${index + 2}`),
    'A0-->A3',
    'A1-->A4',
    'A2-->A5',
  ];
  expect(edges).toHaveLength(100);
  const code = 'flowchart LR\n' + [...nodes, ...edges].join('\n'),
    source = '```mermaid\n' + code + '\n```\n\nend';
  const coldStart = performance.now();
  await page.locator('.cm-content').focus();
  await shortcut(page, 'A');
  await page.keyboard.insertText(source);
  await expect(page.locator('.cm-diagram[data-diagram-status="ready"]')).toHaveCount(1);
  const coldObservedMs = performance.now() - coldStart;
  await expect(page.locator('.cm-diagram g.node')).toHaveCount(50);
  await expect(page.locator('.cm-diagram .flowchart-link')).toHaveCount(100);
  let label = 'Initial';
  const samples: Array<{ elapsed: number; trusted: boolean }> = [];
  try {
    for (let index = 0; index < 12; index++) {
      await page.locator('.cm-diagram').dblclick();
      await shortcut(page, 'Home');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Home');
      for (let char = 0; char < 3; char++) await page.keyboard.press('ArrowRight');
      for (let char = 0; char < label.length; char++) await page.keyboard.press('Shift+ArrowRight');
      const before = await editorSnapshot(page),
        range = before.ranges[0]!;
      expect(
        before.source.slice(Math.min(range.anchor, range.head), Math.max(range.anchor, range.head)),
      ).toBe(label);
      const next = 'Label' + index;
      const watch = await page.evaluateHandle((expected) => {
        let start = 0,
          trusted = false;
        const context = (
          document.querySelector('.cm-content') as HTMLElement & { editContext?: EventTarget }
        ).editContext;
        const input = (event: Event) => {
          if (!Number.isFinite(event.timeStamp) || event.timeStamp <= 0)
            throw new Error('Native text edit timestamp is unavailable');
          start = event.timeStamp;
          trusted = event.isTrusted;
        };
        document.addEventListener('input', input, true);
        context?.addEventListener('textupdate', input);
        let resolve!: (sample: { elapsed: number; trusted: boolean }) => void;
        const promise = new Promise<{ elapsed: number; trusted: boolean }>((done) => {
          resolve = done;
        });
        const observer = new MutationObserver(() => {
          const graph = Array.from(
            document.querySelectorAll<HTMLElement>('.cm-diagram[data-diagram-status="ready"]'),
          ).find((node) => node.dataset.diagramCode?.includes(`A0[${expected}]`));
          if (!start || !graph?.querySelector('svg')?.textContent?.includes(expected)) return;
          observer.disconnect();
          document.removeEventListener('input', input, true);
          context?.removeEventListener('textupdate', input);
          resolve({ elapsed: performance.now() - start, trusted });
        });
        observer.observe(document.querySelector('.cm-editor')!, { childList: true, subtree: true });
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
        expect(sample.elapsed).toBeLessThan(300);
      } finally {
        await watch.evaluate((watch) => watch.dispose());
        await watch.dispose();
      }
      label = next;
    }
    expect((await editorSnapshot(page)).source).toBe(source.replace('Initial', label));
  } finally {
    await test.info().attach('standard-diagram-edit-to-svg', {
      body: JSON.stringify({
        nodes: 50,
        edges: 100,
        samples,
        max: Math.max(...samples.map((sample) => sample.elapsed)),
        coldObservedMs,
        coldLoadIncluded: false,
      }),
      contentType: 'application/json',
    });
  }
});
