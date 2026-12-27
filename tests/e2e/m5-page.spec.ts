import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { setDialogs, selectAllAndType } from './electron-helpers';
import { readFile } from 'node:fs/promises';
test.use({ trace: 'off' });
test('PDF and tiled PNG are isolated from editor layout', async ({ editor }, info) => {
  const { app, page } = editor;
  for (const format of ['pdf', 'png']) {
    const source =
      format === 'pdf'
        ? [
            '# Typilex 排版样张',
            '## 公式与图示',
            '$$\n\\frac{1}{2}+\\frac{1}{2}=1\n$$',
            '~~~js\nconst answer = 42;\n~~~',
            '~~~mermaid\ngraph LR\nA[Draft]-->B[Review]-->C[Publish]\n~~~',
            '## 校样记录',
            ...Array.from(
              { length: 25 },
              (_, n) => '记录 ' + (n + 1) + '　Document proof · 内容与分页检查。',
            ),
            'END OF PROOF',
          ].join('\n\n')
        : Array.from(
            { length: 160 },
            (_, n) => 'Row ' + String(n + 1).padStart(3, '0') + '  ██████████',
          ).join('\n\n');
    await selectAllAndType(page, source);
    const savePath = info.outputPath('proof.' + format);
    await setDialogs(app, { savePath });
    await app.evaluate(
      ({ Menu }, label) => {
        const item = Menu.getApplicationMenu()
          ?.items.flatMap((i) => i.submenu?.items ?? [])
          .find((i) => i.label === label);
        if (!item) throw Error(label);
        item.click();
      },
      format === 'pdf' ? '导出 PDF…' : '导出整页 PNG…',
    );
    await expect
      .poll(
        async () => {
          try {
            return (await readFile(savePath)).length;
          } catch {
            return page
              .locator('body')
              .innerText()
              .then((s) => s.slice(-120));
          }
        },
        { timeout: 15000 },
      )
      .toEqual(expect.any(Number));
    const bytes = await readFile(savePath);
    if (format === 'pdf') {
      expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
      expect(bytes.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(2);
    } else {
      expect(bytes.readUInt32BE(16)).toBe(1024);
      expect(bytes.readUInt32BE(20)).toBeGreaterThan(6200);
    }
    expect((await editorSnapshot(page)).source).toBe(source);
  }
});
