import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppStateFile } from '../../src/main/files/state-file';
import { writeStateFile } from '../../src/main/files/atomic-state';
import { RecentFiles, decodeLegacyRecentFiles } from '../../src/main/files/recent-files';

const directories: string[] = [];
async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'typilex-state-'));
  directories.push(directory);
  return { directory, file: path.join(directory, 'state.json') };
}
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

describe('shared state.json on real disk', () => {
  it('serializes different consumers without losing updates or unknown namespaces', async () => {
    const { directory, file } = await fixture();
    await fs.writeFile(file, JSON.stringify({ schema: 1, future: { retained: true } }));
    const state = new AppStateFile(file),
      recent = new RecentFiles(state);
    await Promise.all([
      recent.remember(path.join(directory, 'first.md'), 1),
      state.update('windows', () => [{ id: 'window', x: 32 }]),
      state.update('files', () => ({ first: { scroll: 15 } })),
      recent.remember(path.join(directory, 'second.md'), 2),
    ]);
    const disk = JSON.parse(await fs.readFile(file, 'utf8'));
    expect(disk).toMatchObject({
      schema: 1,
      future: { retained: true },
      windows: [{ id: 'window', x: 32 }],
      files: { first: { scroll: 15 } },
    });
    expect(disk.recentFiles.map((entry: { name: string }) => entry.name)).toEqual([
      'second.md',
      'first.md',
    ]);
    expect(await state.read('files', (value) => value)).toEqual(disk.files);
  });

  it('retains disk and memory on a failed commit and permits the following update', async () => {
    const { file } = await fixture();
    const original = { schema: 1, windows: [{ x: 1 }], files: { old: 1 } };
    await fs.writeFile(file, JSON.stringify(original));
    let fail = true;
    const state = new AppStateFile(file, async (target, contents) => {
      if (fail) throw Object.assign(Error('disk full'), { code: 'ENOSPC' });
      await writeStateFile(target, contents);
    });
    await expect(state.update('windows', () => [{ x: 2 }])).rejects.toMatchObject({
      code: 'ENOSPC',
    });
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual(original);
    expect(await state.read('windows', (value) => value)).toEqual(original.windows);
    fail = false;
    await state.update('files', () => ({ next: 2 }));
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({
      ...original,
      files: { next: 2 },
    });
  });

  it('isolates reads, failed transforms and the object returned by a writer', async () => {
    const { file } = await fixture();
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((done) => {
      entered = done;
    });
    const waiting = new Promise<void>((done) => {
      release = done;
    });
    const state = new AppStateFile(file, async (target, contents) => {
      entered();
      await waiting;
      await writeStateFile(target, contents);
    });
    const external = [{ x: 1 }];
    const operation = state.update('windows', () => external);
    await started;
    external[0].x = 99;
    release();
    await operation;
    const read = await state.read('windows', (value) => value as { x: number }[]);
    read[0].x = 50;
    await expect(
      state.update('windows', (value) => {
        (value as { x: number }[])[0].x = 40;
        throw Error('transform failed');
      }),
    ).rejects.toThrow('transform failed');
    expect(await state.read('windows', (value) => value)).toEqual([{ x: 1 }]);
    expect(JSON.parse(await fs.readFile(file, 'utf8')).windows).toEqual([{ x: 1 }]);
  });

  it('requires explicit reset and preserves exact corrupt bytes before replacing an invalid root', async () => {
    const { directory, file } = await fixture();
    for (const bytes of [
      Buffer.from('{"schema":1,'),
      Buffer.from('{"schema":2,"windows":[1]}'),
      Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]),
    ]) {
      await fs.writeFile(file, bytes);
      const state = new AppStateFile(file),
        recent = new RecentFiles(state);
      await expect(recent.list()).rejects.toMatchObject({ code: 'STATE_INVALID' });
      await expect(recent.clear()).rejects.toMatchObject({ code: 'STATE_INVALID' });
      expect(await fs.readFile(file)).toEqual(bytes);
      const before = await fs.readdir(directory);
      await recent.clear(true);
      const added = (await fs.readdir(directory)).filter((name) => !before.includes(name));
      expect(added).toHaveLength(1);
      expect(added[0]).toMatch(/^state\.json\.corrupt-/);
      expect(await fs.readFile(path.join(directory, added[0]))).toEqual(bytes);
      expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ schema: 1, recentFiles: [] });
      expect(await recent.list()).toEqual([]);
    }
  });

  it('does not replace an invalid root if preserving its backup fails', async () => {
    const { file } = await fixture();
    // A directory is invalid state and cannot be copied as a state backup.
    await fs.mkdir(file);
    const recent = new RecentFiles(new AppStateFile(file));
    await expect(recent.clear(true)).rejects.toThrow();
    expect((await fs.stat(file)).isDirectory()).toBe(true);
  });

  it('migrates an old recent catalog once, preserving IDs, encoding and the old bytes', async () => {
    const { directory, file } = await fixture(),
      legacy = path.join(directory, 'session', 'recent.json');
    const entry = {
      id: '11111111-1111-1111-1111-111111111111',
      path: path.join(directory, 'café.md'),
      name: 'ignored',
      lastOpened: 10,
      encoding: 'cp1252',
    };
    const bytes = JSON.stringify({ schema: 1, entries: [entry] });
    await fs.mkdir(path.dirname(legacy));
    await fs.writeFile(legacy, bytes);
    const options = { path: legacy, decode: decodeLegacyRecentFiles };
    const state = new AppStateFile(file, undefined, options),
      recent = new RecentFiles(state);
    expect(await recent.list()).toEqual([{ ...entry, name: 'café.md', encoding: 'windows-1252' }]);
    expect(await fs.readFile(legacy, 'utf8')).toBe(bytes);
    expect(JSON.parse(await fs.readFile(file, 'utf8')).recentFiles[0].id).toBe(entry.id);
    await recent.clear();
    expect(await new RecentFiles(new AppStateFile(file, undefined, options)).list()).toEqual([]);
    expect(await fs.readFile(legacy, 'utf8')).toBe(bytes);
  });

  it('preserves invalid legacy bytes and only creates a new state after explicit backup and reset', async () => {
    const { directory, file } = await fixture(),
      legacy = path.join(directory, 'recent.json');
    await fs.writeFile(legacy, '{"schema":1,"entries":[{}]}');
    const recent = new RecentFiles(
      new AppStateFile(file, undefined, { path: legacy, decode: decodeLegacyRecentFiles }),
    );
    await expect(recent.list()).rejects.toMatchObject({ code: 'STATE_INVALID' });
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    await recent.clear(true);
    expect(await fs.readFile(legacy, 'utf8')).toBe('{"schema":1,"entries":[{}]}');
    expect(
      (await fs.readdir(directory)).filter((name) => name.startsWith('recent.json.corrupt-')),
    ).toHaveLength(1);
    expect(await new RecentFiles(file).list()).toEqual([]);
  });

  it('can retry a failed migration without publishing or changing the legacy catalog', async () => {
    const { directory, file } = await fixture(),
      legacy = path.join(directory, 'recent.json');
    const bytes = '{"schema":1,"entries":[]}';
    await fs.writeFile(legacy, bytes);
    let fail = true;
    const recent = new RecentFiles(
      new AppStateFile(
        file,
        async (target, contents) => {
          if (fail) throw Object.assign(Error('disk full'), { code: 'ENOSPC' });
          await writeStateFile(target, contents);
        },
        { path: legacy, decode: decodeLegacyRecentFiles },
      ),
    );
    await expect(recent.list()).rejects.toMatchObject({ code: 'ENOSPC' });
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(legacy, 'utf8')).toBe(bytes);
    fail = false;
    expect(await recent.list()).toEqual([]);
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ schema: 1, recentFiles: [] });
    expect(await fs.readFile(legacy, 'utf8')).toBe(bytes);
  });

  it('rejects oversized reads and updates without replacing previous bytes or memory', async () => {
    const { file } = await fixture();
    const original = '{"schema":1,"windows":[{"x":1}]}';
    await fs.writeFile(file, original);
    const state = new AppStateFile(file);
    await expect(state.update('files', () => 'x'.repeat(16 * 1024 * 1024))).rejects.toMatchObject({
      code: 'STATE_TOO_LARGE',
    });
    expect(await fs.readFile(file, 'utf8')).toBe(original);
    expect(await state.read('files', (value) => value)).toBeUndefined();
    await fs.writeFile(file, Buffer.alloc(16 * 1024 * 1024 + 1, 32));
    await expect(new AppStateFile(file).read('windows', (value) => value)).rejects.toMatchObject({
      code: 'STATE_INVALID',
    });
    expect((await fs.stat(file)).size).toBe(16 * 1024 * 1024 + 1);
  });
});
