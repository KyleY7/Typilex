import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RecentFiles, writeRecentFile } from '../../src/main/files/recent-files';
import { recentFileLimit } from '../../src/shared/recent-files';

const directories: string[] = [];
async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'typilex-recent-'));
  directories.push(directory);
  return { directory, file: path.join(directory, 'state', 'state.json') };
}
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

describe('recent file capability catalog on real disk', () => {
  it('retries transient sharing failures while keeping old bytes until atomic replacement succeeds', async () => {
    const { file } = await fixture();
    await fs.mkdir(path.dirname(file));
    await fs.writeFile(file, 'old');
    let attempts = 0;
    await writeRecentFile(file, 'new', async (source, target) => {
      expect(await fs.readFile(target, 'utf8')).toBe('old');
      if (attempts++ < 2) throw Object.assign(Error('sharing'), { code: 'EPERM' });
      await fs.rename(source, target);
    });
    expect(await fs.readFile(file, 'utf8')).toBe('new');
    expect(await fs.readdir(path.dirname(file))).toEqual(['state.json']);
  });

  it('reports permanent sharing failure, preserves the original and removes only its temporary file', async () => {
    const { file } = await fixture();
    await fs.mkdir(path.dirname(file));
    await fs.writeFile(file, 'old');
    await expect(
      writeRecentFile(file, 'new', async () => {
        throw Object.assign(Error('locked'), { code: 'EACCES' });
      }),
    ).rejects.toMatchObject({ code: 'EACCES' });
    expect(await fs.readFile(file, 'utf8')).toBe('old');
    expect(await fs.readdir(path.dirname(file))).toEqual(['state.json']);
  });
  it('persists the actual selected encoding across a new catalog instance', async () => {
    const { directory, file } = await fixture(),
      store = new RecentFiles(file),
      legacy = path.join(directory, 'café.md');
    await store.remember(legacy, 1, 'cp1252');
    const entry = (await new RecentFiles(file).list())[0];
    expect(entry.encoding).toBe('windows-1252');
    expect(await new RecentFiles(file).get(entry.id)).toMatchObject({
      path: legacy,
      encoding: 'windows-1252',
    });
  });
  it('persists canonical Unicode paths and stable opaque IDs, promotes access and revokes cleared IDs', async () => {
    const { directory, file } = await fixture(),
      store = new RecentFiles(file);
    const first = path.join(directory, '一份 笔记.md'),
      second = path.join(directory, 'second.md');
    expect(await store.list()).toEqual([]);
    await store.remember(first, 1);
    const id = (await store.list())[0].id;
    await store.remember(second, 2);
    await store.remember(first, 3);
    const reopened = new RecentFiles(file),
      entries = await reopened.list();
    expect(entries.map((entry) => entry.path)).toEqual([first, second]);
    expect(entries[0]).toMatchObject({ id, lastOpened: 3, name: '一份 笔记.md' });
    entries[0].path = second;
    expect(await reopened.resolve(id)).toBe(first);
    await expect(reopened.resolve(first)).rejects.toMatchObject({ code: 'RECENT_NOT_FOUND' });
    await reopened.clear();
    await expect(reopened.resolve(id)).rejects.toMatchObject({ code: 'RECENT_NOT_FOUND' });
    expect(await new RecentFiles(file).list()).toEqual([]);
  });

  it('serializes concurrent updates without losing entries and evicts only oldest capabilities', async () => {
    const { directory, file } = await fixture(),
      store = new RecentFiles(file);
    await Promise.all(
      Array.from({ length: recentFileLimit + 3 }, (_, i) =>
        store.remember(path.join(directory, `${i}.md`), i),
      ),
    );
    const entries = await new RecentFiles(file).list();
    expect(entries).toHaveLength(recentFileLimit);
    expect(entries[0].name).toBe(`${recentFileLimit + 2}.md`);
    expect(entries.at(-1)?.name).toBe('3.md');
    expect((await fs.readdir(path.dirname(file))).sort()).toEqual(['state.json']);
  });

  it('retains disk and memory capabilities when commit fails and remains usable afterwards', async () => {
    const { directory, file } = await fixture(),
      original = new RecentFiles(file);
    await original.remember(path.join(directory, 'old.md'), 1);
    const before = await fs.readFile(file),
      old = await original.list();
    const failing = new RecentFiles(file, async () => {
      throw Error('disk full');
    });
    await expect(failing.remember(path.join(directory, 'new.md'), 2)).rejects.toThrow('disk full');
    expect(await failing.list()).toEqual(old);
    expect(await fs.readFile(file)).toEqual(before);
    await original.remember(path.join(directory, 'later.md'), 3);
    expect((await new RecentFiles(file).list()).map((e) => e.name)).toEqual(['later.md', 'old.md']);
  });

  it('preserves invalid recent data until explicit clear without changing other state namespaces', async () => {
    const { directory, file } = await fixture();
    await fs.mkdir(path.dirname(file));
    for (const contents of [
      JSON.stringify({
        schema: 1,
        recentFiles: [{ id: 'invalid', path: directory, lastOpened: 1 }],
        windows: [{ x: 12 }],
        files: { anchor: 5 },
      }),
      JSON.stringify({
        schema: 1,
        windows: [{ x: 12 }],
        files: { anchor: 5 },
        recentFiles: [
          {
            id: '11111111-1111-1111-1111-111111111111',
            path: directory,
            lastOpened: 1,
            encoding: 'invalid-encoding',
          },
        ],
      }),
    ]) {
      await fs.writeFile(file, contents);
      const store = new RecentFiles(file);
      await expect(store.list()).rejects.toMatchObject({ code: 'RECENT_INVALID' });
      await expect(store.remember(path.join(directory, 'new.md'))).rejects.toMatchObject({
        code: 'RECENT_INVALID',
      });
      expect(await fs.readFile(file, 'utf8')).toBe(contents);
      await store.clear();
      expect(await new RecentFiles(file).list()).toEqual([]);
      expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({
        schema: 1,
        recentFiles: [],
        windows: [{ x: 12 }],
        files: { anchor: 5 },
      });
    }
  });

  it('rejects relative paths and invalid timestamps without creating persistence', async () => {
    const { file } = await fixture(),
      store = new RecentFiles(file);
    await expect(store.remember('../escape.md')).rejects.toMatchObject({
      code: 'RECENT_INVALID_PATH',
    });
    await expect(store.remember(path.resolve('a.md'), NaN)).rejects.toMatchObject({
      code: 'RECENT_INVALID_PATH',
    });
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
