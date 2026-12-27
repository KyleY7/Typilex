import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, shortcut } from './electron-helpers';
test.use({ trace: 'off' });
test('format commands use the same selection, source and undo from toolbar, menu and keyboard', async ({
  editor: { app, page },
}) => {
  const cases = [
    ['b', '粗体', '**abc**'],
    ['i', '斜体', '*abc*'],
    ['u', '下划线', '<u>abc</u>'],
    ['k', '链接', '[abc](https://)'],
    ['Shift+k', '代码块', '```\nabc\n```'],
    ['Shift+m', '公式块', '$$\nabc\n$$'],
    ['t', '表格', '| abc | 列二 |\n| --- | --- |\n|  |  |'],
  ];
  await selectAllAndType(page, 'abc');
  const source = async () => (await editorSnapshot(page)).source;
  for (const [key, label, expected] of cases) {
    for (const route of ['keyboard', 'toolbar', 'menu']) {
      await shortcut(page, 'a');
      if (route === 'keyboard') await shortcut(page, key);
      if (route === 'toolbar')
        await page.getByRole('button', { name: '插入' + label, exact: true }).click();
      if (route === 'menu') {
        await page.bringToFront();
        await expect
          .poll(() =>
            app.evaluate(({ BrowserWindow }) => Boolean(BrowserWindow.getFocusedWindow())),
          )
          .toBe(true);
        await app.evaluate(({ Menu, BrowserWindow }, label) => {
          const item = Menu.getApplicationMenu()
            ?.items.find((item) => item.label === '格式')
            ?.submenu?.items.find((item) => item.label === label);
          if (!item?.accelerator) throw Error('No accelerator: ' + label);
          Reflect.apply(item.click, item, [item, BrowserWindow.getFocusedWindow(), {}]);
        }, label);
      }
      await expect.poll(source, { message: label + ' ' + route }).toBe(expected);
      await shortcut(page, 'z');
      await expect.poll(source).toBe('abc');
    }
  }
});
