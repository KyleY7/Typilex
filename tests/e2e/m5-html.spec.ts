import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { setDialogs } from './electron-helpers';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
test.use({ trace: 'off' });
test('HTML variants export the document with self-contained resources', async ({
  editor,
}, info) => {
  const { app, page, directory } = editor;
  const source = [
    '# 导出测试',
    '[TOC]',
    '正文 $x^2$ 和脚注[^n]',
    '~~~js\nconst answer = 42\n~~~',
    '~~~mermaid\ngraph LR\nA-->B\n~~~',
    '![蓝点](dot.png)',
    '<script>evil()</script>',
    '[^n]: 说明',
  ].join('\n\n');
  const path = join(directory, '测试.md');
  await writeFile(path, source);
  await writeFile(
    join(directory, 'dot.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  );
  await setDialogs(app, { openPaths: [path] });
  await page.keyboard.press('ControlOrMeta+o');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source);
  for (const style of ['当前主题', '无主题']) {
    const savePath = info.outputPath(style + '.html');
    await setDialogs(app, { savePath });
    await app.evaluate(
      ({ Menu }, label) => {
        const item = Menu.getApplicationMenu()
          ?.items.flatMap((i) => i.submenu?.items ?? [])
          .find((i) => i.label === label);
        if (!item) throw Error(label);
        item.click();
      },
      '导出 HTML（' + style + '）…',
    );
    await expect
      .poll(() => readFile(savePath, 'utf8').catch(() => ''), { timeout: 20000 })
      .toContain('</html>');
    const html = await readFile(savePath, 'utf8');
    for (const value of [
      '<nav>',
      '<math',
      '<span class="tok-keyword">const',
      'data:image/svg+xml',
      'data:image/png;base64',
      'id="note-1"',
      '&lt;script&gt;',
    ])
      expect(html).toContain(value);
    expect(html).not.toMatch(/<script|class="cm-|contenteditable|<resource-/);
    expect(html.includes('<style>')).toBe(style === '当前主题');
  }
});
