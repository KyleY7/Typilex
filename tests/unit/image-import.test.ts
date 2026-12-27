import { expect, it, beforeEach, afterEach, vi } from 'vitest';
import { join } from 'node:path';
import { mkdtemp, writeFile, readFile, rm, mkdir, symlink, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { editorDefaults } from '../../src/shared/editor-settings';
import { importImages, linkToImage } from '../../src/main/image-import';
import { imageTarget } from '../../src/main/images';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
let dir: string, doc: string, file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'Typilex 图 '));
  doc = join(dir, 'doc.md');
  file = join(dir, '中文 #1(2).png');
  await writeFile(file, png);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
it('keeps original relative or absolute link and round trips reserved characters', async () => {
  for (const relative of [true, false]) {
    const source = linkToImage(file, doc, relative);
    expect(imageTarget(source, doc)).toEqual({ kind: 'local', path: file });
    expect(source.startsWith('file:///')).toBe(!relative);
    expect(source).not.toMatch(/[ #()]/);
  }
  const result = await importImages(
    [file],
    doc,
    '',
    editorDefaults,
    async () => false,
    () => true,
  );
  expect(result.images[0]).toContain('%23');
  expect(result.warnings).toEqual([]);
});
it('prefers YAML, asks once, never overwrites, cancels without creating', async () => {
  const ask = vi.fn(async () => false);
  const settings = { ...editorDefaults, copyImages: true, imageFolder: 'other' };
  expect(
    (await importImages([file], doc, './assets/img', settings, ask, () => true)).images,
  ).toEqual([]);
  expect(await readdir(dir)).toHaveLength(1);
  ask.mockResolvedValue(true);
  const result = await importImages([file, file], doc, './assets/img', settings, ask, () => true);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(result.images[0]).toContain('assets/img/');
  expect(result.images[1]).toContain('-1.png)');
  expect(await readFile(join(dir, 'assets/img', '中文 #1(2)-1.png'))).toEqual(png);
  expect(await readFile(file)).toEqual(png);
});
it('clipboard requires a destination, validates content and rechecks ownership', async () => {
  await expect(
    importImages(
      [png],
      null,
      '',
      editorDefaults,
      async () => true,
      () => true,
    ),
  ).rejects.toThrow();
  const stale = await importImages(
    [png],
    doc,
    '',
    editorDefaults,
    async () => true,
    () => false,
  );
  expect(stale.images).toHaveLength(0);
  const mixed = await importImages(
    [Buffer.from('no image'), png],
    doc,
    '',
    editorDefaults,
    async () => true,
    () => true,
  );
  expect(mixed.images).toHaveLength(1);
  expect(mixed.warnings).toHaveLength(1);
  expect(await readdir(join(dir, 'assets'))).toHaveLength(1);
});
it('requires approval outside document and rejects directory links', async () => {
  const confirm = vi.fn(async () => false);
  await importImages([file], doc, '..', editorDefaults, confirm, () => true);
  expect(confirm).toHaveBeenCalledTimes(1);
  await mkdir(join(dir, 'real'));
  await symlink(join(dir, 'real'), join(dir, 'alias'), 'junction');
  await expect(
    importImages(
      [file],
      doc,
      'alias',
      editorDefaults,
      async () => true,
      () => true,
    ),
  ).rejects.toThrow(/链接/);
  expect(await readdir(join(dir, 'real'))).toEqual([]);
});
