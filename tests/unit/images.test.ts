import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ImageLoader,
  type ImageFetch,
  imageMime,
  imageResource,
  imageTarget,
  readLocalImage,
  readRemoteImage,
} from '../../src/main/images';
import { maxImageBytes } from '../../src/shared/image-contracts';
const svg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><text>甲</text></svg>',
);
const documentPath = path.resolve('docs/document.md');
describe('image-only file and network boundary', () => {
  it('resolves percent escapes, spaces, fragments, file URLs and absolute paths from main-owned metadata', () => {
    expect(imageTarget('assets/a%20b%23c.svg#symbol', documentPath)).toEqual({
      kind: 'local',
      path: path.resolve('docs/assets/a b#c.svg'),
    });
    expect(imageTarget('../a.svg', documentPath)).toEqual({
      kind: 'local',
      path: path.resolve('a.svg'),
    });
    const absolute = path.resolve('a b.svg');
    expect(imageTarget(absolute, null)).toEqual({ kind: 'local', path: absolute });
    expect(imageTarget(pathToFileURL(absolute).href, null)).toEqual({
      kind: 'local',
      path: absolute,
    });
    expect(imageTarget('https://example.invalid/a.svg?q=1#x', null)).toEqual({
      kind: 'remote',
      url: 'https://example.invalid/a.svg?q=1',
    });
  });
  it.each([
    '',
    'javascript:bad()',
    'blob:abc',
    'myeditor://app/secret',
    '//server/share/x',
    '\\\\server\\x',
    '%2f%2fserver/x',
    'file://server/share/x',
    '%00.svg',
    'a\n.svg',
    '%GG.svg',
    'https://u:p@example.invalid/x',
  ])('rejects unsafe or malformed target %s', (source) => {
    expect(() => imageTarget(source, documentPath)).toThrow();
  });
  it('requires a saved base for relative paths and bounds non-data targets', () => {
    expect(() => imageTarget('a.svg', null)).toThrow(/保存/);
    expect(() => imageTarget('a'.repeat(16385), documentPath)).toThrow();
  });
  it('accepts only declared image data with matching bytes and exact base64', () => {
    const target = imageTarget('data:image/svg+xml;base64,' + svg.toString('base64'), null);
    expect(target).toEqual({ kind: 'data', bytes: svg, mime: 'image/svg+xml' });
    expect(imageTarget('data:image/svg+xml,' + encodeURIComponent(svg.toString()), null)).toEqual(
      target,
    );
    expect(imageResource(svg).data).toBe('data:image/svg+xml;base64,' + svg.toString('base64'));
    expect(() => imageResource(svg, 'image/png')).toThrow();
  });
  it.each([
    'data:text/html,<svg>',
    'data:image/svg+xml;base64,@@==',
    'data:image/svg+xml,%GG',
    'data:image/svg+xml,',
  ])('rejects malformed data %s', (source) => expect(() => imageTarget(source, null)).toThrow());
  it.each([
    [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png'],
    [Buffer.from([255, 216, 255]), 'image/jpeg'],
    [Buffer.from('GIF89a'), 'image/gif'],
    [Buffer.from('RIFF1234WEBP'), 'image/webp'],
    [Buffer.from('1234ftypavif'), 'image/avif'],
    [Buffer.from('BM1234'), 'image/bmp'],
    [Buffer.from([0, 0, 1, 0]), 'image/x-icon'],
    [svg, 'image/svg+xml'],
    [Buffer.from('\uFEFF <?xml version="1.0"?>\n<!-- t --> <svg/>'), 'image/svg+xml'],
  ])('checks the signature for %s', (bytes, mime) => expect(imageMime(bytes)).toBe(mime));
  it.each([
    'secret text',
    '<html><svg></svg></html>',
    '<?xml version="1.0"?><secret/>',
    '<!DOCTYPE svg><svg/>',
  ])('rejects non-image file bytes %s', (source) =>
    expect(() => imageResource(Buffer.from(source))).toThrow(),
  );
  it('bounds bytes and reads an actual image regardless of filename extension', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'myeditor-images-'));
    try {
      const file = path.join(directory, 'image.bin');
      await writeFile(file, svg);
      expect(await readLocalImage(file)).toEqual(imageResource(svg));
      await writeFile(file, 'private text');
      await expect(readLocalImage(file)).rejects.toThrow();
      const folder = path.join(directory, 'folder');
      await mkdir(folder);
      await expect(readLocalImage(folder)).rejects.toThrow();
      await writeFile(file, Buffer.alloc(maxImageBytes + 1));
      await expect(readLocalImage(file)).rejects.toThrow();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  it('follows bounded web redirects without credentials, referrer or shared cache', async () => {
    const fetch = vi.fn<ImageFetch>(async () => new Response(svg));
    fetch.mockImplementationOnce(
      async () => new Response(null, { status: 302, headers: { location: '/final' } }),
    );
    expect(
      await readRemoteImage('https://example.invalid/start', fetch, new AbortController().signal),
    ).toEqual(imageResource(svg));
    expect(fetch.mock.calls.map((call) => call[0])).toEqual([
      'https://example.invalid/start',
      'https://example.invalid/final',
    ]);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'manual',
      cache: 'no-store',
    });
  });
  it.each(['file:///secret.svg', 'data:image/svg+xml,<svg/>', 'https://u:p@example.invalid/x'])(
    'rejects redirect destination %s before fetching it',
    async (location) => {
      const fetch = vi.fn(async () => new Response(null, { status: 302, headers: { location } }));
      await expect(
        readRemoteImage('https://example.invalid/x', fetch, new AbortController().signal),
      ).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  it('terminates redirect loops and oversized announced or streamed bodies', async () => {
    const loop = vi.fn(
      async () => new Response(null, { status: 302, headers: { location: '/loop' } }),
    );
    await expect(
      readRemoteImage('https://example.invalid/x', loop, new AbortController().signal),
    ).rejects.toThrow(/重定向/);
    expect(loop).toHaveBeenCalledTimes(6);
    await expect(
      readRemoteImage(
        'https://example.invalid/x',
        async () => new Response(svg, { headers: { 'content-length': String(maxImageBytes + 1) } }),
        new AbortController().signal,
      ),
    ).rejects.toThrow(/16 MiB/);
    await expect(
      readRemoteImage(
        'https://example.invalid/x',
        async () =>
          new Response(
            new ReadableStream({
              start(c) {
                c.enqueue(new Uint8Array(maxImageBytes + 1));
                c.close();
              },
            }),
          ),
        new AbortController().signal,
      ),
    ).rejects.toThrow(/16 MiB/);
  });
  it('authorizes document ownership before work and rechecks it after async network completion', async () => {
    let valid = true;
    const metadata = vi.fn((id: string, owner: number) => {
      if (!valid || id !== 'doc' || owner !== 7) throw new Error('Not owned');
      return { path: documentPath };
    });
    const loader = new ImageLoader(metadata, async () => {
      valid = false;
      return new Response(svg);
    });
    await expect(
      loader.load({ id: 'doc', source: 'https://example.invalid/x' }, 7),
    ).rejects.toThrow('Not owned');
    await expect(loader.load({ id: 'doc', source: 'a.svg' }, 8)).rejects.toThrow('Not owned');
  });
  it('rejects injected base paths, unknown fields, bad payload types and changed document locations', async () => {
    const loader = new ImageLoader(
      () => ({ path: documentPath }),
      async () => new Response(svg),
    );
    for (const value of [
      null,
      [],
      3,
      { id: 'doc', source: 'x', path: documentPath },
      { id: 3, source: 'x' },
    ])
      await expect(loader.load(value, 7)).rejects.toThrow();
    let moved = false;
    const moving = new ImageLoader(
      () => ({ path: moved ? null : documentPath }),
      async () => {
        moved = true;
        return new Response(svg);
      },
    );
    await expect(
      moving.load({ id: 'doc', source: 'https://example.invalid/x' }, 7),
    ).rejects.toThrow(/位置/);
  });
  it('tab switches cancel only pending network previews in the departing document and window', async () => {
    const signals: AbortSignal[] = [];
    const loader = new ImageLoader(
      () => ({ path: null }),
      async (_, options) => {
        signals.push(options.signal!);
        return new Response(svg);
      },
    );
    const request = { id: 'a', source: 'https://example.invalid/a.svg' };
    const jobs = [
      loader.load({ ...request, preview: true }, 7),
      loader.load(request, 7),
      loader.load({ ...request, preview: true, id: 'b' }, 7),
      loader.load({ ...request, preview: true }, 8),
    ];
    loader.cancelPreviews(7, 'a');
    expect(signals.map((s) => s.aborted)).toEqual([true, false, false, false]);
    expect((await Promise.allSettled(jobs)).map((r) => r.status)).toEqual([
      'rejected',
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ]);
  });
  it('cancels released documents and prevents owner work from growing without a bound', async () => {
    const fetch = vi.fn(
      (_url: string, options: RequestInit) =>
        new Promise<Response>((_resolve, reject) =>
          options.signal?.addEventListener('abort', () => reject(new Error('Aborted')), {
            once: true,
          }),
        ),
    );
    const loader = new ImageLoader(() => ({ path: null }), fetch);
    const jobs = Array.from({ length: 16 }, (_, i) =>
      loader.load({ id: String(i), source: 'https://example.invalid/x' }, 7),
    );
    const finished = Promise.allSettled(jobs);
    await expect(
      loader.load({ id: 'overflow', source: 'https://example.invalid/x' }, 7),
    ).rejects.toThrow(/过多/);
    loader.release(7, '0');
    loader.release(7);
    expect((await finished).every((result) => result.status === 'rejected')).toBe(true);
    expect(
      await loader.load(
        { id: 'doc', source: 'data:image/svg+xml;base64,' + svg.toString('base64') },
        7,
      ),
    ).toEqual(imageResource(svg));
  });
});
