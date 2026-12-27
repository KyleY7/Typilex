import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { afterVisibleFrame, selectAllAndType, shortcut } from './electron-helpers';
import type { EditorView } from '@codemirror/view';

test.use({ trace: 'off' });

for (const width of [760, 1240])
  test(`consecutive source mode changes keep the original 100k HTML glyph at width ${width}`, async ({
    editor,
  }, info) => {
    test.setTimeout(120000);
    const { page, app } = editor;
    const source =
      Array.from(
        { length: 100 },
        (_, index) =>
          `# Segment ${index}\n\nA &amp;<br>body ${index} ` + 'body words '.repeat(90) + '\n\n',
      ).join('') + 'end';
    expect(source.length).toBeGreaterThan(100000);
    await app.evaluate(
      ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setSize(width, 760),
      width,
    );
    const samples: Array<{
      location: string;
      cycle: number;
      mode: string;
      anchor: { position: number; top: number };
      errorPx: number;
      measurable: boolean;
      diagnostic?: {
        scrollTop: number;
        viewport: { from: number; to: number };
        blockFrom: number;
        blockLength: number;
        blockHeight: number;
      };
    }> = [];
    try {
      for (const location of ['16000px', '20%', '80%'] as const) {
        await selectAllAndType(page, source);
        await shortcut(page, 'Home');
        await afterVisibleFrame(page);
        await page.locator('.cm-scroller').evaluate((element, location) => {
          element.scrollTop =
            location === '16000px'
              ? 16000
              : element.scrollHeight * (location === '20%' ? 0.2 : 0.8);
        }, location);
        await afterVisibleFrame(page);
        const anchor = await page.locator('.cm-content').evaluate((element) => {
          const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } })
            .cmTile?.root?.view;
          if (!view) throw Error('No actual CodeMirror view');
          const bounds = view.scrollDOM.getBoundingClientRect(),
            content = view.contentDOM.getBoundingClientRect(),
            top = bounds.top + view.scrollDOM.clientTop;
          const position = view.posAtCoords({
            x: Math.max(bounds.left + view.scrollDOM.clientLeft + 1, content.left + 1),
            y: top + 4,
          });
          const glyph = position === null ? null : view.coordsAtPos(position, 1);
          if (position === null || !glyph) throw Error('No actual visible source glyph');
          return { position, top: glyph.top - top };
        });
        for (let cycle = 0; cycle < 10; cycle++)
          for (const mode of ['source', 'preview']) {
            await shortcut(page, '/');
            await expect(page.locator('.workspace')).toHaveAttribute('data-mode', mode);
            await afterVisibleFrame(page);
            const sample: (typeof samples)[number] = {
              location,
              cycle,
              mode,
              anchor,
              errorPx: Infinity,
              measurable: false,
            };
            samples.push(sample);
            await expect
              .poll(async () => {
                const observation = await page
                  .locator('.cm-content')
                  .evaluate((element, anchor) => {
                    const view = (
                      element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }
                    ).cmTile?.root?.view;
                    if (!view) throw Error('No actual CodeMirror view');
                    const glyph = view.coordsAtPos(anchor.position, 1);
                    const errorPx = glyph
                      ? Math.abs(
                          glyph.top -
                            view.scrollDOM.getBoundingClientRect().top -
                            view.scrollDOM.clientTop -
                            anchor.top,
                        )
                      : Infinity;
                    const block = view.lineBlockAt(anchor.position);
                    return {
                      errorPx,
                      measurable: !!glyph,
                      diagnostic: {
                        scrollTop: view.scrollDOM.scrollTop,
                        viewport: view.viewport,
                        blockFrom: block.from,
                        blockLength: block.length,
                        blockHeight: block.height,
                      },
                    };
                  }, anchor);
                Object.assign(sample, observation);
                return sample.errorPx;
              })
              .toBeLessThanOrEqual(2);
          }
        expect((await editorSnapshot(page)).source).toBe(source);
      }
      expect(samples).toHaveLength(60);
    } finally {
      await info.attach('consecutive-mode-source-anchors', {
        body: JSON.stringify({
          width,
          thresholdCssPx: 2,
          expectedTransitions: 60,
          sourceLength: source.length,
          samples,
        }),
        contentType: 'application/json',
      });
    }
  });
