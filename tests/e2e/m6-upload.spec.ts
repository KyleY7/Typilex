import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { setDialogs, shortcut, selectAllAndType } from './electron-helpers';
import { writeFile } from 'node:fs/promises';
import { join, basename, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
test.use({ trace: 'off' });
const data = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const real = process.env.TYPILEX_PICGO_CHECK;
test('single and batch upload, partial failure, cancel, changed document, undo and local detection', async ({
  editor,
}, info) => {
  test.setTimeout(90000);
  const { page, app, directory } = editor;
  const file = join(directory, '文档.md');
  const names = ['a', 'b', 'slow', 'fail'];
  const bytes = names.map((_, i) => Buffer.concat([data, Buffer.from([i])]));
  const files = names.map((n) => join(directory, 'test-' + n + '.png'));
  for (const [i, name] of files.entries()) await writeFile(name, bytes[i]!);
  const source =
    'start\n\n![a](test-a.png "title")\n\n![b](test-b.png)\n\n![bad](test-fail.png)\n\n' +
    String.fromCharCode(96) +
    '![fake](test-a.png)' +
    String.fromCharCode(96);
  await writeFile(file, source);
  let logs = '';
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'image/png' }).end(data);
      return;
    }
    if (req.url === '/heartbeat') {
      res.end(JSON.stringify({ success: true, result: 'alive' }));
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const { list } = JSON.parse(body);
    if (
      req.url !== '/upload' ||
      list.length !== 1 ||
      !files.includes(list[0]) ||
      dirname(list[0]) !== directory
    ) {
      res.writeHead(400).end();
      return;
    }
    const name = basename(list[0]);
    logs += name + '\n';
    if (name.includes('slow')) await new Promise((r) => setTimeout(r, 1600));
    res.end(
      JSON.stringify({
        success: !name.includes('fail'),
        result: ['http://127.0.0.1:36677/' + name],
      }),
    );
  });
  const child = real
    ? spawn(process.execPath, [real, directory], { stdio: 'pipe', windowsHide: true })
    : undefined;
  try {
    if (child) {
      child.stdout.on('data', (chunk) => {
        logs += chunk;
      });
      child.stderr.on('data', (chunk) => {
        logs += chunk;
      });
      await expect.poll(() => logs).toContain('READY');
    } else {
      server.listen(36677, '127.0.0.1');
      await once(server, 'listening');
    }
    await setDialogs(app, { openPaths: [file] });
    await shortcut(page, 'o');
    const body = async () => (await editorSnapshot(page)).source;
    await expect.poll(body).toBe(source);
    await app.evaluate(({ dialog }, dir) => {
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const opts = args.at(-1) as { detail: string };
        if (!opts.detail.includes(dir) || !opts.detail.includes('127.0.0.1:36677/upload'))
          throw Error('wrong target');
        return { response: 0, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
    }, directory);
    const detection = await page.evaluate(() => window.desktop.detectUploader());
    expect(detection.ok && detection.value.live).toBe(true);
    const all = async () => {
      await page.getByRole('button', { name: '视图设置' }).click();
      await page.getByRole('button', { name: '上传全部本地图片…' }).click();
    };
    const first = page.locator('.cm-image img').first();
    await first.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '上传图片…' }).click();
    await expect.poll(body).toContain('![a](http://127.0.0.1:');
    expect(await body()).toContain('![b](test-b.png)');
    if (real) {
      const url = (await body()).match(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]+\.png/)![0];
      expect(url).toContain(createHash('sha256').update(bytes[0]!).digest('hex'));
      expect(Buffer.from(await (await fetch(url)).arrayBuffer())).toEqual(bytes[0]);
    }
    await shortcut(page, 'z');
    await expect.poll(body).toBe(source);
    await all();
    await expect.poll(body).toContain('![b](http://127.0.0.1:');
    expect(await body()).toContain('![a](http://127.0.0.1:');
    expect(await body()).toContain('![bad](test-fail.png)');
    expect(await body()).toContain('![fake](test-a.png)');
    await expect(page.getByRole('alert')).toContainText('已替换 2 处');
    await shortcut(page, 'z');
    await expect.poll(body).toBe(source);
    const slow = 'start\n\n![slow](test-slow.png)';
    await selectAllAndType(page, slow);
    await all();
    await page.getByRole('button', { name: '取消上传' }).click();
    await expect(page.getByRole('alert')).toContainText('已取消上传');
    expect(await body()).toBe(slow);
    await page.waitForTimeout(1900);
    await all();
    await expect(page.getByRole('button', { name: '取消上传' })).toBeVisible();
    await page.locator('.cm-content').focus();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' more');
    await expect(page.getByRole('alert')).toContainText('文档已变化');
    expect(await body()).toBe(slow + ' more');
  } finally {
    if (child) {
      child.stdin.end();
      if (child.exitCode === null) await once(child, 'exit');
    }
    if (server.listening) {
      server.closeAllConnections();
      server.close();
    }
    await writeFile(info.outputPath('upload.log'), logs);
  }
});
