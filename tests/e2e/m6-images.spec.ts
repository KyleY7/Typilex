import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { protectClipboard } from './clipboard-guardian';
import { setDialogs, shortcut } from './electron-helpers';
import { join } from 'node:path';
import { writeFile, readFile, readdir } from 'node:fs/promises';
const b64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
test.use({ trace: 'off' });
test('image drops and native bitmap paste honor YAML, cancel and unique filenames', async ({
  editor,
}) => {
  const { page, app, directory } = editor;
  const file = join(directory, '测试.md');
  const png = join(directory, 'sample #1.png');
  const source = '---\ntypora-copy-images-to: ./相 册\n---\n\nbody';
  await writeFile(file, source);
  await writeFile(png, Buffer.from(b64, 'base64'));
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  const content = async () => (await editorSnapshot(page)).source;
  await expect.poll(content).toBe(source);
  const drop = async () => {
    const cdp = await page.context().newCDPSession(page);
    try {
      const box = await page.locator('.cm-content').boundingBox();
      if (!box) throw Error('missing editor');
      for (const type of ['dragEnter', 'dragOver', 'drop'] as const)
        await cdp.send('Input.dispatchDragEvent', {
          type,
          x: box.x + 20,
          y: box.y + box.height - 5,
          data: { items: [], files: [png], dragOperationsMask: 1 },
        });
    } finally {
      await cdp.detach();
    }
  };
  await app.evaluate(({ dialog }) => {
    let count = 0;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const opts = args.at(-1) as { detail: string; message: string };
      if (!opts.detail.endsWith('相 册') || !opts.message.includes('创建'))
        throw Error('unexpected prompt');
      return { response: count++ ? 0 : 1, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
  await page.keyboard.press('ControlOrMeta+End');
  await drop();
  await page.waitForTimeout(350);
  expect(await content()).toBe(source);
  expect(await readdir(directory)).not.toContain('相 册');
  await drop();
  await expect.poll(content).toContain('![sample #1](%E7%9B%B8%20%E5%86%8C/sample%20%231.png)');
  expect(await readFile(join(directory, '相 册', 'sample #1.png'))).toEqual(
    Buffer.from(b64, 'base64'),
  );
  await shortcut(page, 'z');
  await expect.poll(content).toBe(source);
  await drop();
  await expect.poll(content).toContain('sample%20%231-1.png)');
  await shortcut(page, 'z');
  await expect.poll(content).toBe(source);
  const guardian = await protectClipboard();
  try {
    await app.evaluate(async ({ clipboard, nativeImage, ClipboardItem }, data) => {
      const image = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
      if (image.isEmpty()) throw Error('invalid fixture');
      await clipboard.write([
        new ClipboardItem({
          'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' }),
        }),
      ]);
    }, b64);
    await page.locator('.cm-content').focus();
    await page.keyboard.press('ControlOrMeta+End');
    await shortcut(page, 'v');
    await expect.poll(content).toContain('![image-');
    await expect.poll(() => readdir(join(directory, '相 册'))).toHaveLength(3);
    await shortcut(page, 'z');
    await expect.poll(content).toBe(source);
  } finally {
    await guardian.restore();
  }
});
