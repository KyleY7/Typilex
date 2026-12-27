import { test, expect } from './m2-editor-fixture';
import { dialogCount, selectAllAndType, setDialogs } from './electron-helpers';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
test.use({ trace: 'off' });
test('last settings, save cancellation, explicit guarded overwrite and stale destination', async ({
  editor,
}) => {
  const { page, app, directory } = editor;
  const menu = (name: string) =>
    app.evaluate(({ Menu }, label) => {
      Menu.getApplicationMenu()
        ?.items.flatMap((i) => i.submenu?.items ?? [])
        .find((i) => i.label === label)!
        .click();
    }, name);
  await selectAllAndType(page, '# First');
  const file = join(directory, 'first.html');
  await setDialogs(app, { savePath: file });
  await menu('导出 HTML（无主题）…');
  await expect(page.locator('.notice')).toContainText('first.html');
  await selectAllAndType(page, '# Second');
  await setDialogs(app, { savePath: null });
  await menu('使用上次设置导出…');
  await expect.poll(() => dialogCount(app, 'save')).toBe(2);
  const overwrite = '导出并覆盖上次文件…';
  await menu(overwrite);
  await expect.poll(() => dialogCount(app, 'close')).toBe(1);
  expect(await readFile(file, 'utf8')).toContain('First');
  await app.evaluate(({ dialog }) => {
    const original = dialog.showMessageBox;
    dialog.showMessageBox = (async () => {
      dialog.showMessageBox = original;
      return { response: 1, checkboxChecked: false };
    }) as typeof original;
  });
  await menu(overwrite);
  await expect.poll(() => readFile(file, 'utf8')).toContain('Second');
  expect(await readFile(file, 'utf8')).not.toContain('<style>');
  await writeFile(file, 'outside');
  await menu(overwrite);
  await expect(page.locator('.notice')).toContainText('已改变');
  expect(await readFile(file, 'utf8')).toBe('outside');
});
test('page settings survive panel reopen, full PNG uses the chosen width', async ({
  editor,
}, info) => {
  const { app, page } = editor;
  await selectAllAndType(page, 'Hello');
  const open = () =>
    app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()
        ?.items.flatMap((i) => i.submenu?.items ?? [])
        .find((i) => i.label === '导出与页面设置…')!
        .click(),
    );
  await open();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox').first().selectOption('png');
  await dialog.getByRole('spinbutton').fill('780');
  await dialog.getByText('保存设置').click();
  await open();
  await dialog.getByRole('combobox').first().selectOption('png');
  await expect(dialog.getByRole('spinbutton')).toHaveValue('780');
  const savePath = info.outputPath('custom.png');
  await setDialogs(app, { savePath });
  await dialog.getByText('导出…', { exact: true }).click();
  await expect(page.locator('.notice')).toContainText('custom.png');
  expect((await readFile(savePath)).readUInt32BE(16)).toBe(780);
});
