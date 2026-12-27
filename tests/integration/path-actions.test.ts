import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { FolderService } from '../../src/main/files/folders';
import { FileService } from '../../src/main/files/file-service';
import { RecentFiles } from '../../src/main/files/recent-files';
import { BackupStore } from '../../src/main/files/backups';
import { RecoveryStore } from '../../src/main/files/recovery';
import { PathJournal } from '../../src/main/files/path-journal';
import {
  validateCommand,
  validateLeaf,
  inspectEntry,
  moveExclusive,
  createEntry,
} from '../../src/main/files/path-actions';

const helper = path.resolve(
  'out/native',
  process.platform === 'win32' ? 'windows-directory.exe' : 'posix-move',
);
describe('folder operations on real disk', () => {
  let dir: string, profile: string, root: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(tmpdir(), 'typilex-tree-'));
    profile = path.join(dir, 'profile');
    root = path.join(dir, '文档 ' + randomUUID());
    await fs.mkdir(root);
    await fs.mkdir(profile);
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  it('rejects extra keys, path segments, reserved names and ungranted roots', async () => {
    for (const name of [
      '',
      '..',
      './a',
      'D:notes',
      'aux.txt',
      'COM1',
      'con .md',
      'trailing.',
      'a\\b',
      'x?y',
      'nul\0',
      'foo ',
    ])
      expect(() => validateLeaf(name)).toThrow();
    const target = { entry: { rootId: 'id', segments: [] } };
    for (const value of [
      { action: 'rename', target, name: 'safe' },
      { action: 'trash', target },
      { action: 'newFile', target, name: '../escape' },
      { action: 'move', target: { documentId: 'id' }, path: 'D:/unsafe' },
      { action: 'rename', target: { documentId: 'id', entry: target.entry }, name: 'x' },
    ])
      expect(() => validateCommand(value)).toThrow();
    const folders = new FolderService(async () => ({ entries: [], truncated: false }));
    const grant = await folders.grant(root, 10);
    const ref = { rootId: grant.id, segments: [] };
    await expect(folders.entry(ref, 11)).rejects.toThrow();
    const link = path.join(root, 'escape');
    await fs.symlink(profile, link, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(folders.entry({ ...ref, segments: ['escape'] }, 10)).rejects.toThrow();
    await folders.grant(profile, 10);
    await expect(folders.entry(ref, 10)).rejects.toThrow();
  });
  it('uses exclusive creation and moves, refuses links, replacement and directory recursion', async () => {
    const parent = await inspectEntry(root);
    const file = await createEntry(parent, 'notes.md', 'newFile');
    const folder = await createEntry(parent, '项目', 'newFolder');
    await fs.writeFile(file, 'A');
    await expect(createEntry(parent, 'notes.md', 'newFile')).rejects.toMatchObject({
      code: 'PATH_EXISTS',
    });
    await expect(createEntry(parent, '项目', 'newFolder')).rejects.toMatchObject({
      code: 'PATH_EXISTS',
    });
    const src = await inspectEntry(file);
    await fs.writeFile(path.join(folder, 'notes.md'), 'B');
    await expect(
      moveExclusive(helper, src, await inspectEntry(folder), 'notes.md'),
    ).rejects.toMatchObject({ code: 'PATH_EXISTS' });
    expect(await fs.readFile(file, 'utf8')).toBe('A');
    expect(await fs.readFile(path.join(folder, 'notes.md'), 'utf8')).toBe('B');
    await expect(
      moveExclusive(helper, await inspectEntry(folder), await inspectEntry(folder), 'child'),
    ).rejects.toThrow();
    await fs.rename(file, file + '.old');
    await fs.writeFile(file, 'replacement');
    await expect(moveExclusive(helper, src, parent, 'late.md')).rejects.toMatchObject({
      code: 'STALE_PATH',
    });
    await moveExclusive(helper, await inspectEntry(file), await inspectEntry(folder), '新名字.md');
    expect(await fs.readFile(path.join(folder, '新名字.md'), 'utf8')).toBe('replacement');
  });
  it('resumes interrupted directory migration after restart, retaining recent identity and historical bytes', async () => {
    const file = path.join(root, '文档.md'),
      to = path.join(dir, '移动后'),
      next = path.join(to, '文档.md');
    await fs.writeFile(file, 'now');
    const files = new FileService();
    const backups = new BackupStore(path.join(profile, 'backups'));
    const recovery = new RecoveryStore(profile, (id, owner) => files.grant(id, owner));
    await recovery.initialize();
    const recent = new RecentFiles(path.join(profile, 'state.json'));
    await recent.remember(file);
    const id = (await recent.list())[0].id;
    await backups.capture(file, Buffer.from('prior\r\n行'), 'UTF-8');
    const old = (await backups.list(file)).entries[0];
    const entry = await inspectEntry(root);
    const journal = new PathJournal(profile, backups, recovery, recent);
    await journal.prepare(entry, to);
    await moveExclusive(helper, entry, await inspectEntry(dir), path.basename(to));
    const restarted = new PathJournal(profile, backups, recovery, recent);
    await restarted.resume();
    expect(await recent.resolve(id)).toBe(next);
    expect((await backups.list(next)).entries).toEqual([old]);
    expect((await backups.preview(next, old.id)).text).toBe('prior\n行');
    expect((await backups.list(file)).entries).toEqual([]);
    await restarted.resume();
    expect(await fs.readFile(next, 'utf8')).toBe('now');
  });
  it('updates open descendants in both windows, permits save at the new name only and refuses external changes', async () => {
    const files = new FileService();
    const first = path.join(root, '甲.md'),
      second = path.join(root, '乙.md');
    await fs.writeFile(first, 'one');
    await fs.writeFile(second, 'two');
    const a = await files.openFile(first, 1),
      b = await files.openFile(second, 2);
    const entry = await inspectEntry(root),
      dest = path.join(dir, 'after');
    const owners: number[] = [];
    const move = () =>
      files.changePath(
        entry,
        dest,
        async () => moveExclusive(helper, entry, await inspectEntry(dir), 'after'),
        (owner) => owners.push(owner),
        async () => {},
      );
    await move();
    expect(owners).toEqual([1, 2]);
    expect(files.getMetadata(a.id, 1).path).toBe(path.join(dest, '甲.md'));
    expect(files.getMetadata(b.id, 2).path).toBe(path.join(dest, '乙.md'));
    await files.saveDocument({ ...a, text: 'edited', saveAs: false, revision: 1 }, 1);
    expect(await fs.readFile(path.join(dest, '甲.md'), 'utf8')).toBe('edited');
    await expect(fs.access(first)).rejects.toThrow();
    await fs.writeFile(path.join(dest, '乙.md'), 'external');
    await expect(
      files.changePath(
        await inspectEntry(dest),
        root,
        async () => {},
        () => {},
        async () => {},
      ),
    ).rejects.toMatchObject({ code: 'DISK_CONFLICT' });
  });
});
