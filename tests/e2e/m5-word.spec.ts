import { test, expect } from './m2-editor-fixture';
import { protectClipboard } from './clipboard-guardian';
import { selectAllAndType } from './electron-helpers';
import { writeFile, access } from 'node:fs/promises';
test.use({ trace: 'off' });
test('manual Word paste checkpoint', async ({ editor }, info) => {
  test.skip(process.env.TYPILEX_WORD !== '1', 'interactive Word session');
  test.setTimeout(200000);
  const clipboard = await protectClipboard();
  try {
    const source =
      '# Typilex 样张\n\n- **粗体项目**\n- 第二项\n\n| 名称 | 数值 |\n|---|---|\n| 测试 | 42 |\n\n公式 $x^2 + y^2$';
    await selectAllAndType(editor.page, source);
    await editor.page.keyboard.press('ControlOrMeta+a');
    await editor.page.keyboard.press('ControlOrMeta+c');
    await expect
      .poll(async () => (await clipboard.readText()).replaceAll('\r\n', '\n'))
      .toBe(source);
    expect(await clipboard.readHtml()).toContain('<table');
    await writeFile(info.outputPath('ready.md'), source);
    await expect
      .poll(
        () =>
          access(info.outputPath('finish')).then(
            () => true,
            () => false,
          ),
        { timeout: 160000 },
      )
      .toBe(true);
  } finally {
    await clipboard.restore();
  }
});
