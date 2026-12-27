import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, shortcut } from './electron-helpers';

test.use({ trace: 'off' });

for (const direction of ['forward', 'reverse'] as const) {
  for (const [kind, source] of [
    ['multiline', '# 标题😀\n\n**粗体** 和😀\n\n> 引用\n\n尾'],
    ['long paragraph', `开头😀${'中文é😀'.repeat(160)}结尾`],
  ] as const) {
    test(`${direction} replacement across the native input window preserves the caret and undo in a ${kind}`, async ({
      editor,
    }) => {
      const { page } = editor;
      const toggle = page.getByRole('button', { name: '源码模式', exact: true });
      await toggle.click();
      await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'source');
      await selectAllAndType(page, source);
      await shortcut(page, direction === 'forward' ? 'Home' : 'End');
      await shortcut(page, direction === 'forward' ? 'Shift+End' : 'Shift+Home');
      const selected =
        direction === 'forward'
          ? { anchor: 0, head: source.length }
          : { anchor: source.length, head: 0 };
      expect((await editorSnapshot(page)).ranges).toEqual([selected]);
      // The view and its bounded native context survive both layout changes.
      await toggle.click();
      await toggle.click();
      await page.locator('.cm-content').focus();
      expect((await editorSnapshot(page)).ranges).toEqual([selected]);
      await page.keyboard.insertText('替换😀');
      expect(await editorSnapshot(page)).toEqual({
        source: '替换😀',
        ranges: [{ anchor: 4, head: 4 }],
      });
      await page.keyboard.press('Enter');
      expect((await editorSnapshot(page)).source).toBe('替换😀\n');
      await shortcut(page, 'Z');
      expect((await editorSnapshot(page)).source).toBe('替换😀');
      await shortcut(page, 'Z');
      expect((await editorSnapshot(page)).source).toBe(source);
      await shortcut(page, 'Shift+Z');
      expect((await editorSnapshot(page)).source).toBe('替换😀');
    });
  }
}
