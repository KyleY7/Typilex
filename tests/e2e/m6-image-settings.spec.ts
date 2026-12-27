import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { setDialogs, shortcut } from './electron-helpers';
import { join } from 'node:path';
import { writeFile, readFile, realpath, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
test.use({ trace: 'off' });
test('global image folder, absolute paths, no-copy and a confirmed custom program round trip', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const doc = join(directory, 'notes.md');
  const file = join(directory, 'a & b.png');
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  );
  await writeFile(doc, 'start');
  await writeFile(file, bytes);
  await setDialogs(app, { openPaths: [doc] });
  await page.locator('.cm-content').focus();
  await shortcut(page, 'o');
  const body = async () => (await editorSnapshot(page)).source;
  await expect.poll(body).toBe('start');
  const drop = async () => {
    await page.locator('.cm-content').focus();
    await page.keyboard.press('ControlOrMeta+End');
    const box = await page.locator('.cm-content').boundingBox();
    if (!box) throw Error('missing editor');
    const client = await page.context().newCDPSession(page);
    try {
      for (const type of ['dragEnter', 'dragOver', 'drop'] as const)
        await client.send('Input.dispatchDragEvent', {
          type,
          x: box.x + 12,
          y: box.y + box.height - 4,
          data: { items: [], files: [file], dragOperationsMask: 1 },
        });
    } finally {
      await client.detach();
    }
  };
  await drop();
  await expect.poll(body).toContain('](a%20%26%20b.png)');
  expect(await readdir(directory)).not.toContain('assets');
  await shortcut(page, 'z');
  await expect.poll(body).toBe('start');
  const program = await realpath(process.execPath);
  const script = join(directory, 'local program.cjs');
  const receipt = join(directory, 'receipt');
  const output = join(directory, '全局', 'a & b.png');
  await writeFile(
    script,
    "const fs=require('node:fs');fs.writeFileSync(process.argv[2],process.argv[3]);console.log('http://127.0.0.1:1/checked.png')",
  );
  await page.getByRole('button', { name: '视图设置' }).click();
  await page.getByRole('button', { name: '偏好设置…' }).click();
  const dialog = page.locator('.preferences-dialog');
  await dialog.getByRole('button', { name: '更多设置' }).click();
  await dialog.getByLabel('插入图片时尽可能使用相对路径').uncheck();
  await dialog.getByLabel('将拖入的图片复制到图片目录').check();
  await dialog.getByLabel('图片目录', { exact: true }).fill('./全局');
  await dialog.getByLabel('图片上传方式').selectOption('command');
  await dialog.getByLabel('程序绝对路径').fill(program);
  await dialog.getByLabel('参数模板').fill(JSON.stringify([script, receipt, '{file}']));
  await dialog.getByRole('button', { name: '应用' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.cm-content')).toBeFocused();
  await app.evaluate(
    ({ dialog }, p) => {
      let calls = 0;
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const opts = args.at(-1) as { detail: string; defaultId: number };
        if (opts.defaultId !== 1) throw Error('unsafe prompt');
        if (opts.detail.endsWith('全局')) return { response: 0, checkboxChecked: false };
        if (!opts.detail.includes(p.output) || !opts.detail.includes(p.program))
          throw Error('unexpected upload');
        return { response: calls++ ? 0 : 1, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
    },
    { program, output },
  );
  await drop();
  await expect.poll(body).toContain('](' + pathToFileURL(output).href + ')');
  const original = await body();
  expect(await readFile(output)).toEqual(bytes);
  const all = async () => {
    await page.getByRole('button', { name: '视图设置' }).click();
    await page.getByRole('button', { name: '上传全部本地图片…' }).click();
  };
  await all();
  await expect(page.getByRole('alert')).toContainText('已取消上传');
  expect(await readdir(directory)).not.toContain('receipt');
  expect(await body()).toBe(original);
  await all();
  await expect.poll(body).toContain('](http://127.0.0.1:1/checked.png)');
  expect(await readFile(receipt, 'utf8')).toBe(output);
  await shortcut(page, 'z');
  await expect.poll(body).toBe(original);
});
