import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { protectClipboard } from './clipboard-guardian';
import { setDialogs, shortcut } from './electron-helpers';
import { join } from 'node:path';
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
test.use({ trace: 'off' });
const svg = (width: number) =>
  '<svg xmlns="http://www.w3.org/2000/svg" width="' +
  width +
  '" height="40"><rect width="100%" height="40" fill="#20594f"/></svg>';
test('image menu uses live offsets, clipboard pixels, HTML and Markdown, reload, move, trash confirmation', async ({
  editor,
}, info) => {
  const { page, app, directory } = editor;
  const file = join(directory, '图.md'),
    pic = join(directory, 'demo.svg'),
    folder = join(directory, 'pics');
  const source = 'intro\n\n![示例](demo.svg "注释")\n\nend';
  await mkdir(folder);
  await writeFile(file, source);
  await writeFile(pic, svg(160));
  await setDialogs(app, { openPaths: [file] });
  await shortcut(page, 'o');
  const body = async () => (await editorSnapshot(page)).source;
  const img = page.locator('.cm-image img');
  const menu = page.locator('.image-menu');
  const action = async (name: string) => {
    await img.click({ button: 'right' });
    await expect(menu).toBeVisible({ timeout: 2500 });
    await menu.getByRole('menuitem', { name, exact: true }).click();
  };
  await expect.poll(body).toBe(source);
  await expect(img).toHaveCSS('width', '160px');
  await action('50%');
  await expect.poll(body).toContain('width="80"');
  await expect(img).toHaveCSS('width', '80px');
  await action('转为 Markdown');
  await expect.poll(body).toBe(source);
  await action('转为 HTML');
  await expect.poll(body).toContain('<img src="demo.svg"');
  await action('转为 Markdown');
  await expect.poll(body).toBe(source);
  await writeFile(pic, svg(220));
  await action('重新加载全部图片');
  await expect(img).toHaveCSS('width', '220px');
  const guardian = await protectClipboard();
  try {
    await guardian.seed();
    await action('复制图片');
    await expect
      .poll(() =>
        app.evaluate(async ({ clipboard }) =>
          (await clipboard.read()).some((item) => item.types.includes('image/png')),
        ),
      )
      .toBe(true);
  } finally {
    await guardian.restore();
  }
  await action('删除引用');
  await expect.poll(body).toBe('intro\n\n\n\nend');
  expect(await readFile(pic, 'utf8')).toBe(svg(220));
  await shortcut(page, 'z');
  await expect.poll(body).toBe(source);
  await setDialogs(app, { savePath: join(directory, 'new.svg') });
  await action('重命名图片…');
  await expect.poll(body).toContain('new.svg');
  await setDialogs(app, { savePath: join(folder, 'new.svg') });
  await action('移动图片…');
  await expect.poll(body).toContain('pics/new.svg');
  expect(await readFile(join(folder, 'new.svg'), 'utf8')).toBe(svg(220));
  await app.evaluate(
    ({ dialog, shell }, file) => {
      let n = 0;
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const opts = args.at(-1) as { detail: string };
        if (!opts.detail.startsWith(file)) throw Error('wrong target');
        return { response: n++ ? 0 : 1, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
      shell.trashItem = async (target) => {
        if (target !== file) throw Error('wrong target');
        await process.getBuiltinModule('node:fs/promises').rename(file, file + '.test-trash');
      };
    },
    join(folder, 'new.svg'),
  );
  await action('删除引用并移到回收站…');
  await page.waitForTimeout(250);
  expect(await body()).toContain('pics/new.svg');
  await img.click({ button: 'right' });
  await page.screenshot({ path: info.outputPath('image-menu.png'), scale: 'css' });
  await menu.getByRole('menuitem', { name: '删除引用并移到回收站…' }).click();
  await expect.poll(body).toBe('intro\n\n\n\nend');
  expect(await readdir(folder)).toEqual(['new.svg.test-trash']);
});
