import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { afterVisibleFrame, selectAllAndType, setDialogs, shortcut } from './electron-helpers';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { Page } from '@playwright/test';
import type { EditorView } from '@codemirror/view';

test.use({ trace: 'off' });
const svg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#527b61"/></svg>';
const data = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
async function openFile(editor: Parameters<typeof setDialogs>[0], page: Page, file: string) {
  await setDialogs(editor, { openPaths: [file] });
  await shortcut(page, 'o');
  await expect(page.getByRole('tab', { selected: true })).toHaveText(basename(file));
  await shortcut(page, 'End');
}
async function server() {
  const requests: Array<{ url: string; headers: IncomingHttpHeaders }> = [],
    delayed: ServerResponse[] = [];
  const http = createServer((request, response) => {
    requests.push({ url: request.url!, headers: request.headers });
    if (request.url?.startsWith('/slow.svg')) {
      delayed.push(response);
      return;
    }
    if (request.url === '/redirect') {
      response
        .writeHead(302, { location: '/image.svg', 'set-cookie': 'image-test=controlled; Path=/' })
        .end();
      return;
    }
    if (request.url === '/loop') {
      response.writeHead(302, { location: '/loop' }).end();
      return;
    }
    if (request.url === '/file-redirect') {
      response.writeHead(302, { location: 'file:///forbidden.svg' }).end();
      return;
    }
    if (request.url === '/announced-big') {
      response.writeHead(200, { 'content-length': String(16 * 1024 * 1024 + 1) }).flushHeaders();
      return;
    }
    if (request.url === '/stream-big') {
      response.writeHead(200).end(Buffer.alloc(16 * 1024 * 1024 + 1));
      return;
    }
    if (request.url === '/truncated') {
      response.writeHead(200, { 'content-length': '1000' }).write('partial');
      setImmediate(() => response.destroy());
      return;
    }
    if (request.url === '/bad-status') {
      response.writeHead(600).end(svg);
      return;
    }
    if (request.url === '/invalid') {
      response.writeHead(200, { 'content-type': 'image/png' }).end('private text');
      return;
    }
    response.writeHead(200, { 'content-type': 'image/svg+xml' }).end(svg);
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('Missing image test server');
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    release: () => {
      for (const response of delayed.splice(0))
        response.writeHead(200, { 'content-type': 'image/svg+xml' }).end(svg);
    },
    close: async () => {
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

test('local images render while four slow network images are still pending', async ({ editor }) => {
  const remote = await server();
  try {
    const { page, app, directory } = editor;
    const file = join(directory, 'mixed.md');
    const links = Array.from({ length: 4 }, (_, i) => `![slow](${remote.url}/slow.svg?${i})`);
    await writeFile(join(directory, 'fast.svg'), svg);
    await writeFile(file, ['start', ...links, '![local](fast.svg)', 'end'].join('\n\n'));
    await openFile(app, page, file);
    await expect.poll(() => remote.requests.length).toBe(4);
    await expect(page.locator('.cm-image img[alt="local"]')).toHaveJSProperty('naturalWidth', 120, {
      timeout: 2000,
    });
    await expect(page.locator('[data-image-status="pending"]')).toHaveCount(4);
    remote.release();
    await expect(page.locator('.cm-image img')).toHaveCount(5);
  } finally {
    remote.release();
    await remote.close();
  }
});

test('switching away from slow network tabs frees preview slots for local files', async ({
  editor,
}) => {
  const remote = await server();
  try {
    const { page, directory, app } = editor;
    await writeFile(join(directory, 'local.svg'), svg);
    const local = join(directory, 'local.md');
    await writeFile(local, 'start\n\n![local](local.svg)\n\nend');
    await openFile(app, page, local);
    await expect(page.locator('.cm-image img')).toHaveCount(1);
    for (let i = 0; i < 4; i++) {
      const file = join(directory, 'slow-' + i + '.md');
      const links = Array.from(
        { length: 4 },
        (_, j) => `![slow](${remote.url}/slow.svg?${i}-${j})`,
      );
      await writeFile(file, ['start', ...links, 'end'].join('\n\n'));
      await openFile(app, page, file);
      await expect.poll(() => remote.requests.length, { timeout: 2500 }).toBe(4 * (i + 1));
    }
    await page.getByRole('tab', { name: 'local.md' }).click();
    await expect(page.locator('.cm-image img')).toHaveJSProperty('naturalWidth', 120);
  } finally {
    remote.release();
    await remote.close();
  }
});

test('returning to a tab reuses the same network image without a second download', async ({
  editor,
}) => {
  const remote = await server();
  try {
    const { page } = editor;
    await selectAllAndType(page, `![web](${remote.url}/image.svg)\n\nend`);
    await expect(page.locator('.cm-image img')).toHaveJSProperty('naturalWidth', 120);
    await shortcut(page, 'n');
    await expect(page.getByRole('tab')).toHaveCount(2);
    await page.getByRole('tab').first().click();
    await expect(page.locator('.cm-image img')).toHaveJSProperty('naturalWidth', 120);
    expect(remote.requests).toHaveLength(1);
  } finally {
    await remote.close();
  }
});

test('large local preview uses binary, revalidates cached bytes and leaves export embedded', async ({
  editor,
}) => {
  const { page, app, directory } = editor;
  const file = join(directory, 'large.md'),
    pic = join(directory, 'large.bmp');
  async function bitmap(width: number) {
    const bytes = Buffer.alloc(54 + width * 256 * 3);
    bytes.write('BM');
    bytes.writeUInt32LE(bytes.length, 2);
    bytes.writeUInt32LE(54, 10);
    bytes.writeUInt32LE(40, 14);
    bytes.writeUInt32LE(width, 18);
    bytes.writeUInt32LE(256, 22);
    bytes.writeUInt16LE(1, 26);
    bytes.writeUInt16LE(24, 28);
    await writeFile(pic, bytes);
    return bytes;
  }
  const original = await bitmap(512);
  await writeFile(file, 'start\n\n![big](large.bmp)\n\nend');
  await openFile(app, page, file);
  const image = page.locator('.cm-image img');
  await expect(image).toHaveJSProperty('naturalWidth', 512);
  await expect(image).toHaveAttribute('src', /^blob:/);
  const tab = page.getByRole('tab', { name: 'large.md' });
  const id = (await tab.getAttribute('data-document-id'))!;
  const result = await page.evaluate(async (id) => {
    const request = { id, source: 'large.bmp' };
    const first = await window.desktop.loadImage({ ...request, preview: true });
    if (!first.ok || !('version' in first.value)) throw Error('Expected binary preview');
    const next = await window.desktop.loadImage({
      ...request,
      preview: true,
      known: first.value.version,
    });
    const embedded = await window.desktop.loadImage(request);
    return {
      reused: next.ok && next.value.data === null,
      encoded: embedded.ok && embedded.value.data,
    };
  }, id);
  expect(result.reused).toBe(true);
  expect(result.encoded).toBe('data:image/bmp;base64,' + original.toString('base64'));
  await shortcut(page, 'n');
  await expect(image).toHaveCount(0);
  await bitmap(384);
  await tab.click();
  await expect(image).toHaveJSProperty('naturalWidth', 384);
  await bitmap(256);
  await image.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '重新加载全部图片' }).click();
  await expect(image).toHaveJSProperty('naturalWidth', 256);
});

test('data images display plain alt, reveal exact source by pointer and restore preview without editing', async ({
  editor,
}) => {
  const { page } = editor;
  const source = `before ![甲😀 **alt**](${data} "title") after\n\nend`;
  await selectAllAndType(page, source);
  const image = page.locator('.cm-image img');
  await expect(image).toHaveAttribute('alt', '甲😀 alt');
  await expect(image).toHaveJSProperty('naturalWidth', 120);
  const before = await editorSnapshot(page);
  await image.click();
  await expect(image).toHaveCount(0);
  await expect(page.locator('.cm-content')).toContainText('![甲😀 **alt**]');
  expect((await editorSnapshot(page)).source).toBe(source);
  await shortcut(page, 'End');
  await expect(image).toHaveJSProperty('naturalWidth', 120);
  await shortcut(page, '/');
  await expect(image).toHaveCount(0);
  expect(await editorSnapshot(page)).toEqual(before);
  await shortcut(page, '/');
  await expect(image).toHaveCount(1);
});

test('relative encoded local paths, empty alt, headings, tasks, quotes and tables use image-only resources', async ({
  editor,
}) => {
  const { page, app, directory } = editor;
  await mkdir(join(directory, 'assets'));
  await writeFile(join(directory, 'assets', '甲 a#b.svg'), svg);
  const target = 'assets/%E7%94%B2%20a%23b.svg',
    file = join(directory, 'local-images.md');
  const source = `![](${target})\n\n# ![heading](${target})\n\n> ![quote](${target})\n\n- [ ] ![task](${target})\n\n| A |\n| - |\n| ![cell](${target}) |\n\nend`;
  await writeFile(file, source);
  await openFile(app, page, file);
  await expect(page.locator('.cm-image[data-image-status="ready"]')).toHaveCount(5);
  expect(
    await page.locator('.cm-image img').evaluateAll((images) =>
      images.map((image) => ({
        alt: (image as HTMLImageElement).alt,
        width: (image as HTMLImageElement).naturalWidth,
        protocol: new URL((image as HTMLImageElement).src).protocol,
      })),
    ),
  ).toEqual(
    ['', 'heading', 'quote', 'task', 'cell'].map((alt) => ({ alt, width: 120, protocol: 'data:' })),
  );
  await page.locator('.cm-md-table .cm-image img').click();
  await expect(page.locator('.cm-md-table')).toHaveCount(0);
  await expect(page.locator('.cm-content')).toContainText(`![cell](${target})`);
  expect((await editorSnapshot(page)).source).toBe(source);
  await shortcut(page, 'End');
  await expect(page.locator('.cm-image[data-image-status="ready"]')).toHaveCount(5);
});

test('reference definition edits refresh images in all containers and one undo restores exact source', async ({
  editor,
}) => {
  const { page } = editor;
  const alternate = 'b.svg';
  await writeFile(join(editor.directory, 'a.svg'), svg);
  await writeFile(join(editor.directory, 'b.svg'), svg.replace('width="120"', 'width="180"'));
  const source = `![body][id]\n\n# ![heading][id]\n\n| A |\n| - |\n| ![cell][id] |\n\n[id]: a.svg "old"`;
  const file = join(editor.directory, 'references.md');
  await writeFile(file, source);
  await openFile(editor.app, page, file);
  await expect(page.locator('.cm-image[data-image-status="ready"]')).toHaveCount(3);
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.insertText(`[id]: ${alternate} "new"`);
  await expect(page.locator('.cm-image[data-image-status="ready"]')).toHaveCount(3);
  for (const image of await page.locator('.cm-image').all()) {
    await expect(image).toHaveAttribute('data-image-source', alternate);
    await expect(image).toHaveAttribute('title', /^new/);
    await expect(image.locator('img')).toHaveJSProperty('naturalWidth', 180);
  }
  await shortcut(page, 'z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source);
  for (const image of await page.locator('.cm-image').all())
    await expect(image).toHaveAttribute('data-image-source', 'a.svg');
});

test('web images use bounded main-process loading with redirects and no cookies or referrer', async ({
  editor,
}) => {
  const remote = await server();
  try {
    const { page, app } = editor;
    await app.evaluate(async ({ session }, url) => {
      await session.defaultSession.cookies.set({ url, name: 'private-test', value: 'controlled' });
    }, remote.url);
    await selectAllAndType(page, `![web](${remote.url}/redirect)\n\nend`);
    await expect(page.locator('.cm-image img')).toHaveJSProperty('naturalWidth', 120);
    expect(remote.requests.map((request) => request.url)).toEqual(['/redirect', '/image.svg']);
    expect(
      remote.requests.every(
        (request) => request.headers.cookie === undefined && request.headers.referer === undefined,
      ),
    ).toBe(true);
    await expect(page.locator('.cm-image img')).toHaveAttribute(
      'src',
      /^data:image\/svg\+xml;base64,/,
    );
    await test.info().attach('image-web-request-scope', {
      body: JSON.stringify({
        requests: remote.requests.map((request) => request.url),
        cookiesAbsent: true,
        referrerAbsent: true,
        rendererCspRelaxed: false,
      }),
      contentType: 'application/json',
    });
  } finally {
    await remote.close();
  }
});

test('PNG, JPEG and WebP raster files decode through the same local image boundary', async ({
  editor,
}) => {
  const { page, app, directory } = editor;
  const images = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 3;
    canvas.height = 2;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Missing canvas');
    context.fillStyle = '#527b61';
    context.fillRect(0, 0, 3, 2);
    return ['image/png', 'image/jpeg', 'image/webp'].map((mime) => ({
      mime,
      data: canvas.toDataURL(mime),
    }));
  });
  for (let index = 0; index < images.length; index++)
    await writeFile(
      join(directory, `raster${index}.bin`),
      Buffer.from(images[index].data.split(',')[1], 'base64'),
    );
  const source =
      images.map((image, index) => `![${image.mime}](raster${index}.bin)`).join('\n\n') + '\n\nend',
    file = join(directory, 'raster.md');
  await writeFile(file, source);
  await openFile(app, page, file);
  await expect(page.locator('.cm-image[data-image-status="ready"]')).toHaveCount(3);
  for (let index = 0; index < images.length; index++) {
    const image = page.locator('.cm-image img').nth(index);
    await expect(image).toHaveJSProperty('naturalWidth', 3);
    await expect(image).toHaveJSProperty('naturalHeight', 2);
    await expect(image).toHaveAttribute('src', new RegExp('^data:' + images[index].mime));
  }
  expect((await editorSnapshot(page)).source).toBe(source);
});

test('real image IPC rejects redirect escapes, broken streams and size overflow, then remains usable', async ({
  editor,
}) => {
  const remote = await server();
  try {
    const { page } = editor,
      document = await page.evaluate(() => window.desktop.newDocument());
    if (!document.ok) throw new Error('Missing owned image test document');
    const results = [];
    for (const suffix of [
      '/file-redirect',
      '/loop',
      '/announced-big',
      '/stream-big',
      '/truncated',
      '/bad-status',
      '/invalid',
    ]) {
      const result = await page.evaluate(
        ({ id, source }) => window.desktop.loadImage({ id, source }),
        { id: document.value.id, source: remote.url + suffix },
      );
      expect(result.ok, suffix).toBe(false);
      results.push({ suffix, rejected: !result.ok });
    }
    const good = await page.evaluate(({ id, source }) => window.desktop.loadImage({ id, source }), {
      id: document.value.id,
      source: remote.url + '/image.svg',
    });
    expect(good.ok).toBe(true);
    await page.evaluate((id) => window.desktop.releaseDocument(id), document.value.id);
    await test.info().attach('image-network-boundaries', {
      body: JSON.stringify({ results, recovered: good.ok }),
      contentType: 'application/json',
    });
  } finally {
    remote.release();
    await remote.close();
  }
});

test('keyboard entry reveals image source, editing and undo retain a single source document', async ({
  editor,
}) => {
  const { page } = editor,
    source = `![alt](${data})\n\nend`;
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-image[data-image-status="ready"]')).toHaveCount(1);
  await shortcut(page, 'Home');
  await expect(page.locator('.cm-image')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.insertText('甲😀');
  const edited = source.slice(0, 2) + '甲😀' + source.slice(2);
  expect((await editorSnapshot(page)).source).toBe(edited);
  await shortcut(page, 'z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(source);
  await shortcut(page, 'End');
  await expect(page.locator('.cm-image img')).toHaveAttribute('alt', 'alt');
});

test('bad files, missing paths and unsafe schemes show editable errors without changing source', async ({
  editor,
}) => {
  const { page, app, directory } = editor,
    file = join(directory, 'bad-images.md');
  await writeFile(join(directory, 'secret.txt'), 'private text');
  const source = '![bad](secret.txt) ![missing](missing.svg) ![unsafe](javascript:bad)\n\nend';
  await writeFile(file, source);
  await openFile(app, page, file);
  await expect(page.locator('.cm-image[data-image-status="error"]')).toHaveCount(3);
  await expect(page.locator('.cm-content')).not.toContainText('private text');
  await page.locator('.cm-image').first().click();
  await expect(page.locator('.cm-content')).toContainText('![bad](secret.txt)');
  expect((await editorSnapshot(page)).source).toBe(source);
  const request = await page.evaluate(() =>
    window.desktop.loadImage({ id: 'not-owned', source: 'secret.txt' }),
  );
  expect(request.ok).toBe(false);
});

test('saving an untitled document enables relative images and Save As changes their base without source edits', async ({
  editor,
}) => {
  const { page, app, directory } = editor;
  const source = '![local](image.svg)\n\nend';
  await writeFile(join(directory, 'image.svg'), svg);
  await selectAllAndType(page, source);
  await expect(page.locator('.cm-image')).toHaveAttribute('data-image-status', 'error');
  const file = join(directory, 'saved.md');
  await setDialogs(app, { savePath: file });
  await shortcut(page, 's');
  await expect(page.locator('.cm-image img')).toHaveJSProperty('naturalWidth', 120);
  await mkdir(join(directory, 'other'));
  await writeFile(join(directory, 'other', 'image.svg'), svg.replace('width="120"', 'width="180"'));
  const copy = join(directory, 'other', 'copy.md');
  await setDialogs(app, { savePath: copy });
  await shortcut(page, 'Shift+S');
  await expect(page.locator('.cm-image img')).toHaveJSProperty('naturalWidth', 180);
  await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(file, 'utf8')).toBe(source);
  expect(await readFile(copy, 'utf8')).toBe(source);
});

test('SVG content stays inside img: scripts, foreign HTML and external resources never enter the page', async ({
  editor,
}) => {
  const remote = await server();
  try {
    const hostile = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" onload="window.__imageBad=true"><script>window.__imageBad=true</script><image href="${remote.url}/leak"/><foreignObject width="50" height="20"><div xmlns="http://www.w3.org/1999/xhtml" onclick="window.__imageBad=true">text</div></foreignObject><rect width="10" height="10"/></svg>`;
    await selectAllAndType(
      editor.page,
      `![svg](data:image/svg+xml;base64,${Buffer.from(hostile).toString('base64')})\n\nend`,
    );
    await expect(editor.page.locator('.cm-image img')).toHaveJSProperty('naturalWidth', 120);
    await afterVisibleFrame(editor.page);
    expect(remote.requests).toEqual([]);
    expect(await editor.page.evaluate(() => Reflect.get(window, '__imageBad'))).toBeUndefined();
    await expect(
      editor.page.locator('.cm-content svg, .cm-content script, .cm-content foreignObject'),
    ).toHaveCount(0);
  } finally {
    await remote.close();
  }
});

test('async results arriving during synthetic composition wait for reconciliation without another key', async ({
  editor,
}) => {
  const remote = await server();
  try {
    const { page } = editor;
    await page.evaluate(() => {
      const decode = HTMLImageElement.prototype.decode;
      Reflect.set(window, '__decodedImageCount', 0);
      HTMLImageElement.prototype.decode = function () {
        return Reflect.apply(decode, this, []).then(() => {
          Reflect.set(
            window,
            '__decodedImageCount',
            Reflect.get(window, '__decodedImageCount') + 1,
          );
        });
      };
    });
    await selectAllAndType(page, `![slow](${remote.url}/slow.svg)\n\nend`);
    await expect.poll(() => remote.requests.length).toBe(1);
    const handle = await page.locator('.cm-image').elementHandle();
    if (!handle) throw new Error('Missing image placeholder');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
    remote.release();
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, '__decodedImageCount')))
      .toBe(1);
    await expect
      .poll(async () => handle.evaluate((element) => element.dataset.imageStatus))
      .toBe('pending');
    await afterVisibleFrame(page);
    await expect(page.locator('.cm-image img')).toHaveCount(0);
    await cdp.send('Input.insertText', { text: '你' });
    await expect(page.locator('.cm-image img')).toHaveJSProperty('naturalWidth', 120);
    await test.info().attach('image-composition-scope', {
      body: JSON.stringify({
        nativeOsImeAcceptance: false,
        pendingWhileComposing: true,
        publishedAfterCommitWithoutExtraKey: true,
      }),
      contentType: 'application/json',
    });
    await cdp.detach();
  } finally {
    remote.release();
    await remote.close();
  }
});

test('a delayed image response cannot publish into a different document', async ({ editor }) => {
  const remote = await server();
  try {
    const { page } = editor;
    await selectAllAndType(page, `![slow](${remote.url}/slow.svg)\n\nend`);
    await expect.poll(() => remote.requests.length).toBe(1);
    await shortcut(page, 'n');
    await selectAllAndType(page, 'other document');
    remote.release();
    await afterVisibleFrame(page);
    expect((await editorSnapshot(page)).source).toBe('other document');
    await expect(page.locator('.cm-image')).toHaveCount(0);
  } finally {
    remote.release();
    await remote.close();
  }
});

test('image loading, source reveal and mode changes preserve original BOM and mixed EOL bytes', async ({
  editor,
}) => {
  const { page, app, directory } = editor,
    input = join(directory, 'bytes.md'),
    output = join(directory, 'bytes-copy.md');
  const raw = `![甲😀](${data})\r\n\r\ntext\nend\r`;
  const bytes = Buffer.concat([Buffer.from([239, 187, 191]), Buffer.from(raw)]);
  await writeFile(input, bytes);
  await openFile(app, page, input);
  await expect(page.locator('.cm-image img')).toHaveJSProperty('naturalWidth', 120);
  await page.locator('.cm-image img').click();
  await shortcut(page, 'End');
  await shortcut(page, '/');
  await shortcut(page, '/');
  await setDialogs(app, { savePath: output });
  await shortcut(page, 'Shift+S');
  await expect.poll(async () => readFile(output).catch(() => null)).toEqual(bytes);
  expect(await readFile(input)).toEqual(bytes);
});

test('delayed image layout preserves the first visible source glyph within two CSS pixels', async ({
  editor,
}) => {
  const remote = await server();
  try {
    const { page } = editor;
    const source =
      Array.from(
        { length: 160 },
        (_, i) =>
          `P${i} ` +
          'body text '.repeat(70) +
          (i === 80 ? `\n\n![slow](${remote.url}/slow.svg)` : ''),
      ).join('\n\n') + '\n\nend';
    await selectAllAndType(page, source);
    await page.locator('.cm-scroller').evaluate((scroller) => {
      const content = scroller.querySelector('.cm-content') as HTMLElement & {
        cmTile?: { root?: { view?: EditorView } };
      };
      const view = content.cmTile?.root?.view;
      if (!view) throw new Error('Missing view');
      const position = view.state.doc.toString().indexOf('P82 ');
      scroller.scrollTop +=
        view.lineBlockAt(position).top +
        view.documentTop -
        scroller.getBoundingClientRect().top -
        scroller.clientTop;
    });
    await afterVisibleFrame(page);
    await expect.poll(() => remote.requests.length).toBe(1);
    const anchor = await page.locator('.cm-content').evaluate((element) => {
      const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } }).cmTile
        ?.root?.view;
      if (!view) throw new Error('Missing view');
      const bounds = view.scrollDOM.getBoundingClientRect(),
        content = view.contentDOM.getBoundingClientRect(),
        top = bounds.top + view.scrollDOM.clientTop;
      const position = view.posAtCoords({
          x: Math.max(bounds.left + 1, content.left + 1),
          y: top + 4,
        }),
        coordinates = position === null ? null : view.coordsAtPos(position, 1);
      if (position === null || !coordinates) throw new Error('Missing visible source glyph');
      return { position, top: coordinates.top - top };
    });
    expect(anchor.position).toBeGreaterThan(
      source.indexOf('![slow]') + `![slow](${remote.url}/slow.svg)`.length,
    );
    const beforeHeight = await page
      .locator('.cm-image')
      .evaluate((element) => element.getBoundingClientRect().height);
    remote.release();
    await expect(page.locator('.cm-image[data-image-status="ready"]')).toHaveCount(1);
    const afterHeight = await page
      .locator('.cm-image')
      .evaluate((element) => element.getBoundingClientRect().height);
    expect(afterHeight - beforeHeight).toBeGreaterThan(20);
    let error = Infinity;
    await expect
      .poll(async () => {
        await afterVisibleFrame(page);
        error = await page.locator('.cm-content').evaluate((element, anchor) => {
          const view = (element as HTMLElement & { cmTile?: { root?: { view?: EditorView } } })
            .cmTile?.root?.view;
          const coordinates = view?.coordsAtPos(anchor.position, 1);
          return !view || !coordinates
            ? Infinity
            : Math.abs(
                coordinates.top -
                  view.scrollDOM.getBoundingClientRect().top -
                  view.scrollDOM.clientTop -
                  anchor.top,
              );
        }, anchor);
        return error;
      })
      .toBeLessThanOrEqual(2);
    await test.info().attach('image-layout-anchor', {
      body: JSON.stringify({
        anchor,
        beforeHeight,
        afterHeight,
        errorPx: error,
        sourceUnchanged: (await editorSnapshot(page)).source === source,
      }),
      contentType: 'application/json',
    });
  } finally {
    remote.release();
    await remote.close();
  }
});
