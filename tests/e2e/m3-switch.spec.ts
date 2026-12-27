import { test, expect } from './m2-editor-fixture';
import { setDialogs, shortcut, afterVisibleFrame } from './electron-helpers';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

test.use({ trace: 'off' });
test('tab switch through short, middle and end viewports reaches an editable painted first screen under 200ms', async ({
  editor,
}, info) => {
  const { app, page, directory } = editor;
  const lengths = [3, 650, 2600];
  const documents = lengths.map((length, i) =>
    Array.from(
      { length },
      (_, j) => '文章' + i + ' 第' + j + '段 ' + 'text '.repeat(9) + '\n\n',
    ).join(''),
  );
  const files = documents.map((_, i) => join(directory, 'viewport-' + i + '.md'));
  await Promise.all(files.map((file, i) => writeFile(file, documents[i])));
  await setDialogs(app, { openPaths: files });
  await shortcut(page, 'o');
  const tabs = page.getByRole('tab'),
    scroll = page.locator('.cm-scroller');
  await expect(tabs).toHaveCount(4);
  const tops: number[] = [];
  const anchors: { text: string; offset: number }[] = [];
  for (const i of [0, 1, 2]) {
    await tabs.nth(i + 1).click();
    await afterVisibleFrame(page);
    await scroll.evaluate((el, fraction) => {
      el.scrollTop = (el.scrollHeight - el.clientHeight) * fraction;
    }, i / 2);
    await afterVisibleFrame(page);
    tops[i] = await scroll.evaluate((el) => el.scrollTop);
    anchors[i] = await scroll.evaluate((el) => {
      const top = el.getBoundingClientRect().top;
      const first = [...el.querySelectorAll('.cm-line')].find(
        (line) => line.getBoundingClientRect().bottom > top && line.textContent?.startsWith('文章'),
      );
      if (!first) throw Error('Missing initial visible source line');
      return { text: first.textContent!, offset: first.getBoundingClientRect().top - top };
    });
    if (i > 0) expect(tops[i]).toBeGreaterThan(100);
  }
  const samples = [];
  for (let round = 0; round < 5; round++) {
    for (const i of [0, 1, 2]) {
      const sample = await tabs.nth(i + 1).evaluate(async (button, i) => {
        const started = performance.now();
        (button as HTMLButtonElement).click();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        const content = document.querySelector<HTMLElement>('.cm-content')!;
        const scroller = document.querySelector<HTMLElement>('.cm-scroller')!;
        const bounds = scroller.getBoundingClientRect();
        const visible = Array.from(content.querySelectorAll('.cm-line')).find((line) => {
          const rect = line.getBoundingClientRect();
          return (
            rect.bottom > bounds.top &&
            rect.top < bounds.bottom &&
            line.textContent?.startsWith('文章' + i + ' ')
          );
        });
        return {
          i,
          visible: !!visible,
          text: visible?.textContent,
          offset: visible ? visible.getBoundingClientRect().top - bounds.top : null,
          editable: content.isContentEditable && document.activeElement === content,
          top: scroller.scrollTop,
          duration: performance.now() - started,
        };
      }, i);
      samples.push(sample);
      expect(sample.visible).toBe(true);
      expect(sample.editable).toBe(true);
      expect(sample.text).toBe(anchors[i].text);
      expect(Math.abs(sample.offset! - anchors[i].offset)).toBeLessThan(4);
    }
  }
  const report = {
    characters: documents.map((s) => s.length),
    tops,
    anchors,
    samples,
    max: Math.max(...samples.map((s) => s.duration)),
  };
  await writeFile(info.outputPath('switch-latency.json'), JSON.stringify(report, null, 2));
  expect(report.max).toBeLessThan(200);
});
