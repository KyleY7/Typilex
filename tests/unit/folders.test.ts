import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  FolderService,
  validateFolderReference,
  validateFolderRead,
} from '../../src/main/files/folders';
import { createDirectoryReader } from '../../src/main/files/directory-reader';
import type { FolderFilter } from '../../src/shared/folders';

const execute = promisify(execFile);
const directories: string[] = [];
const reader = createDirectoryReader(path.resolve('out/native/windows-directory.exe'));
async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'typilex-folders-'));
  directories.push(directory);
  const folder = path.join(directory, 'root');
  await fs.mkdir(folder);
  const service = new FolderService(reader);
  const root = await service.grant(folder, 1);
  const list = (segments: string[] = [], filter: FolderFilter = { mode: 'all' }) =>
    service.list({ rootId: root.id, segments, filter }, 1);
  return { directory, folder, service, root, list };
}
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    const relative = path.relative(os.tmpdir(), path.resolve(directory));
    if (
      path.isAbsolute(relative) ||
      !relative.startsWith('typilex-folders-') ||
      relative.includes(path.sep)
    )
      throw Error('Fixture escaped temporary root');
    await fs.rm(directory, { recursive: true, force: true });
  }
});

describe('owner-scoped folders on the actual filesystem', () => {
  it('enumerates Unicode names, sorts folders first and resolves a granted file', async () => {
    const { folder, root, service, list } = await fixture();
    await fs.mkdir(path.join(folder, '目录'));
    for (const name of ['note10.md', 'note2.md', '中文😀.md'])
      await fs.writeFile(path.join(folder, name), 'fixture');
    const listing = await list();
    expect(listing.truncated).toBe(false);
    expect(listing.entries.map((entry) => entry.name)).toEqual([
      '目录',
      'note2.md',
      'note10.md',
      '中文😀.md',
    ]);
    expect(await service.file({ rootId: root.id, segments: ['中文😀.md'] }, 1)).toBe(
      await fs.realpath(path.join(folder, '中文😀.md')),
    );
    listing.entries[0].segments.push('untrusted-change');
    root.path = 'changed-by-caller';
    expect((await list()).entries[0].segments).toEqual(['目录']);
  });
  it('hides dot files normally and leaves directories reachable for relative glob matches', async () => {
    const { folder, list } = await fixture();
    await fs.mkdir(path.join(folder, 'nested'));
    for (const name of ['.dot.md', 'top.md', 'note.txt', 'nested/child.md'])
      await fs.writeFile(path.join(folder, name), 'fixture');
    expect((await list([], { mode: 'normal' })).entries.map((entry) => entry.name)).toEqual([
      'nested',
      'note.txt',
      'top.md',
    ]);
    expect((await list()).entries.some((entry) => entry.name === '.dot.md' && entry.hidden)).toBe(
      true,
    );
    expect(
      (await list([], { mode: 'glob', pattern: '**/*.md' })).entries.map((entry) => entry.name),
    ).toEqual(['nested', 'top.md']);
    expect(
      (await list(['nested'], { mode: 'glob', pattern: '**/*.md' })).entries.map(
        (entry) => entry.name,
      ),
    ).toEqual(['child.md']);
  });
  it.runIf(process.platform === 'win32')(
    'uses real HIDDEN attributes without treating an ordinary name as visible',
    async () => {
      const { folder, list } = await fixture();
      const file = path.join(folder, '系统隐藏 中文.md');
      await fs.writeFile(file, 'hidden');
      await execute('attrib.exe', ['+h', file], { windowsHide: true });
      expect((await list([], { mode: 'normal' })).entries).toEqual([]);
      expect((await list()).entries).toMatchObject([{ name: '系统隐藏 中文.md', hidden: true }]);
    },
  );
  it('rejects ungranted roots, other owners and path or schema injection', async () => {
    const { service, root } = await fixture();
    await expect(
      service.list({ rootId: root.id, segments: [], filter: { mode: 'all' } }, 2),
    ).rejects.toMatchObject({ code: 'FOLDER_NOT_GRANTED' });
    await expect(
      service.file({ rootId: 'unknown', segments: ['file.md'] }, 1),
    ).rejects.toMatchObject({ code: 'FOLDER_NOT_GRANTED' });
    for (const segments of [
      ['..'],
      ['.'],
      ['/absolute'],
      ['nul\0'],
      ...(process.platform === 'win32' ? [['C:drive'], ['\\escape']] : []),
    ])
      expect(() => validateFolderReference({ rootId: root.id, segments })).toThrow(
        '文件夹请求无效',
      );
    for (const value of [
      null,
      { rootId: root.id, segments: [], path: 'extra' },
      { rootId: root.id, segments: [], filter: { mode: 'all', pattern: 'extra' } },
      { rootId: root.id, segments: [], filter: { mode: 'glob', pattern: 12 } },
    ])
      expect(() => validateFolderRead(value)).toThrow();
  });
  it('blocks links outside the root and cyclic links while allowing a link into a child directory', async () => {
    const { directory, folder, root, service, list } = await fixture();
    const outside = path.join(directory, 'outside');
    await fs.mkdir(outside);
    await fs.mkdir(path.join(folder, 'inside'));
    await fs.writeFile(path.join(outside, 'secret.md'), 'outside');
    const type = process.platform === 'win32' ? 'junction' : 'dir';
    await fs.symlink(outside, path.join(folder, 'external'), type);
    await fs.symlink(folder, path.join(folder, 'cycle'), type);
    await fs.symlink(path.join(folder, 'inside'), path.join(folder, 'internal'), type);
    const entries = (await list()).entries;
    expect(entries.find((entry) => entry.name === 'external')?.accessible).toBe(false);
    expect(entries.find((entry) => entry.name === 'cycle')?.accessible).toBe(false);
    expect(entries.find((entry) => entry.name === 'internal')?.accessible).toBe(true);
    await expect(
      service.file({ rootId: root.id, segments: ['external', 'secret.md'] }, 1),
    ).rejects.toMatchObject({ code: 'FOLDER_OUTSIDE_ROOT' });
    expect((await list(['internal'])).entries).toEqual([]);
  });
  it('recognizes an indirect cycle through two directory links', async () => {
    const { folder, list } = await fixture();
    await fs.mkdir(path.join(folder, 'A'));
    await fs.mkdir(path.join(folder, 'B'));
    const type = process.platform === 'win32' ? 'junction' : 'dir';
    await fs.symlink(path.join(folder, 'B'), path.join(folder, 'A', 'toB'), type);
    await fs.symlink(path.join(folder, 'A'), path.join(folder, 'B', 'toA'), type);
    expect((await list(['A'])).entries[0].accessible).toBe(true);
    expect((await list(['A', 'toB'])).entries[0].accessible).toBe(false);
  });
  it('revokes old roots when selecting another and discards an in-flight listing on owner release', async () => {
    const { directory, folder, root, service } = await fixture();
    const another = path.join(directory, 'another');
    await fs.mkdir(another);
    await service.grant(another, 1);
    await expect(
      service.list({ rootId: root.id, segments: [], filter: { mode: 'all' } }, 1),
    ).rejects.toMatchObject({ code: 'FOLDER_NOT_GRANTED' });
    let release!: () => void, entered!: () => void;
    const started = new Promise<void>((done) => {
      entered = done;
    });
    const waiting = new Promise<void>((done) => {
      release = done;
    });
    const pendingService = new FolderService(async (file) => {
      entered();
      await waiting;
      return reader(file);
    });
    const pendingRoot = await pendingService.grant(folder, 3);
    const pending = pendingService.list(
      { rootId: pendingRoot.id, segments: [], filter: { mode: 'all' } },
      3,
    );
    const rejection = expect(pending).rejects.toMatchObject({ code: 'FOLDER_NOT_GRANTED' });
    await started;
    pendingService.releaseOwner(3);
    release();
    await rejection;
  });
  it('rejects a replaced root instead of silently granting its replacement', async () => {
    const { directory, folder, list } = await fixture();
    await fs.rename(folder, path.join(directory, 'old-root'));
    await fs.mkdir(folder);
    await expect(list()).rejects.toMatchObject({ code: 'FOLDER_CHANGED' });
  });
  it.runIf(process.platform === 'win32')(
    'reads a real path longer than MAX_PATH and reports a missing adapter as failure',
    async () => {
      const { folder, list } = await fixture();
      const segments = Array.from({ length: 6 }, () => 'nested-' + 'x'.repeat(36));
      const long = path.join(folder, ...segments);
      await fs.mkdir(long, { recursive: true });
      await fs.writeFile(path.join(long, '中文.md'), 'long');
      expect(long.length).toBeGreaterThan(260);
      expect((await list(segments)).entries[0].name).toBe('中文.md');
      await expect(
        createDirectoryReader(path.join(folder, 'missing.exe'))(folder),
      ).rejects.toMatchObject({ code: 'DIRECTORY_READ_FAILED' });
    },
  );
});
