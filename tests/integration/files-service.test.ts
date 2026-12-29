import * as fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { BackupStore, validateVersionRequest } from '../../src/main/files/backups';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FileService,
  nativeFileSystem,
  type FileSystemOperations,
} from '../../src/main/files/file-service';
import { encodeFile } from '../../src/main/files/encoding';
import { diskRequest } from '../../src/main/files/document-watcher';
import { Preferences } from '../../src/main/files/preferences';
import { defaultAutosave } from '../../src/shared/autosave';
import type { OpenedDocument, SaveRequest } from '../../src/shared/contracts';

const owner = 11;
const temporaryRoot = fileURLToPath(new URL('../../../../work/files-tests/', import.meta.url));

function request(document: OpenedDocument, changes: Partial<SaveRequest> = {}): SaveRequest {
  return {
    id: document.id,
    revision: 1,
    text: document.text,
    newlines: document.newlines,
    defaultLineEnding: document.defaultLineEnding,
    encoding: document.encoding,
    bom: document.bom,
    saveAs: false,
    ...changes,
  };
}

function gate(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe('FileService on actual temporary files', () => {
  let directory: string;
  let filePath: string;

  beforeEach(async () => {
    await fs.mkdir(temporaryRoot, { recursive: true });
    directory = await fs.mkdtemp(path.join(temporaryRoot, 'case-'));
    filePath = path.join(directory, '中文 document.md');
  });

  afterEach(async () => {
    const relative = path.relative(temporaryRoot, path.resolve(directory));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('Refusing cleanup outside the isolated file-test directory.');
    }
    await fs.chmod(filePath, 0o600).catch(() => undefined);
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('reopens the same owned bytes explicitly and rejects unknown encodings, stale disk or incompatible BOM', async () => {
    const files = new FileService();
    await fs.writeFile(filePath, Buffer.from('café\r\n', 'utf8'));
    const doc = await files.openFile(filePath, owner);
    const input = {
      id: doc.id,
      baseline: doc.diskVersion!,
      version: doc.diskVersion!,
      encoding: 'windows-1252',
    };
    const req = diskRequest(input, true);
    expect(() => diskRequest({ ...input, encoding: 'base64' }, true)).toThrow();
    expect(() => diskRequest({ ...input, version: 'old' }, true)).toThrow();
    expect(() => diskRequest(input, false)).toThrow();
    await expect(files.adoptDisk(req, owner + 1)).rejects.toThrow();
    const reopened = await files.adoptDisk(req, owner);
    expect(reopened).toMatchObject({
      text: 'cafÃ©\n',
      id: doc.id,
      encoding: input.encoding,
      defaultLineEnding: 'CRLF',
    });
    await fs.writeFile(filePath, '\ufeffchanged');
    await expect(files.adoptDisk(req, owner)).rejects.toMatchObject({ code: 'STALE_DISK' });
    const fresh = new FileService();
    const bom = await fresh.openFile(filePath, owner);
    await expect(
      fresh.adoptDisk(
        { ...req, id: bom.id, version: bom.diskVersion!, baseline: bom.diskVersion! },
        owner,
      ),
    ).rejects.toMatchObject({ code: 'ENCODING_BOM_MISMATCH' });
    expect(fresh.getMetadata(bom.id, owner)).toMatchObject({ encoding: 'UTF-8', bom: true });
  });

  it('preserves unrelated JSON5 syntax and comments across serialized settings writes and restart', async () => {
    const file = path.join(directory, 'config.json5'),
      preferences = new Preferences(file);
    expect(await preferences.load()).toEqual(defaultAutosave);
    const lines =
      "// autosave: { mode: 'timer' }\n unknown: [ { autosave: 'nested } //', }, ], /* { } */\n schema: 1,\n";
    await fs.writeFile(file, '\uFEFF{\n' + lines + '}');
    const settings = { mode: 'blur', intervalSeconds: 12, onSwitch: true };
    await Promise.all([preferences.update(defaultAutosave), preferences.update(settings)]);
    const text = await fs.readFile(file, 'utf8');
    expect(text).toContain(lines);
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(await new Preferences(file).load()).toEqual(settings);
    await fs.writeFile(
      file,
      "{schema:1, 'autosave': {mode:'off', intervalSeconds:20, onSwitch:false,}, extra:'//',}",
    );
    await preferences.update(settings);
    expect(await preferences.load()).toEqual(settings);
  });

  it('rejects invalid preference ranges, unsupported schemas, and refuses to overwrite broken config', async () => {
    const file = path.join(directory, 'config.json5'),
      preferences = new Preferences(file);
    for (const invalid of [
      null,
      [],
      { ...defaultAutosave, mode: 'always' },
      { ...defaultAutosave, onSwitch: 1 },
      { ...defaultAutosave, path: filePath },
      ...[NaN, 4, 3601, 5.5].map((intervalSeconds) => ({ ...defaultAutosave, intervalSeconds })),
    ]) {
      expect(() => preferences.update(invalid)).toThrow();
    }
    for (const source of [
      '{',
      '{schema:2}',
      '{schema:1,autosave:true}',
      "{schema:1,autosave:{mode:'timer',intervalSeconds:1,onSwitch:false}}",
    ]) {
      await fs.writeFile(file, source);
      await expect(preferences.load()).rejects.toMatchObject({ code: 'CONFIG_INVALID' });
      await expect(preferences.update(defaultAutosave)).rejects.toMatchObject({
        code: 'CONFIG_INVALID',
      });
      expect(await fs.readFile(file, 'utf8')).toBe(source);
    }
  });

  it('binds external versions to the owner, source baseline and exact reviewed bytes', async () => {
    const service = new FileService();
    await fs.writeFile(filePath, 'first');
    const doc = await service.openFile(filePath, owner);
    const req = { id: doc.id, baseline: doc.diskVersion! };
    for (const malformed of [
      null,
      [],
      { ...req, path: filePath },
      { ...req, id: 42 },
      { ...req, version: 'x' },
    ])
      expect(() => diskRequest(malformed, false)).toThrow();
    await expect(service.checkDisk(req, owner + 1)).rejects.toMatchObject({
      code: 'DOCUMENT_OWNERSHIP',
    });
    expect(await service.checkDisk(req, owner)).toEqual({ kind: 'unchanged' });
    await fs.writeFile(filePath, 'second');
    const result = await service.checkDisk(req, owner);
    if (result.kind !== 'changed') throw Error('Expected external edit');
    await fs.writeFile(filePath, 'third!');
    await expect(
      service.adoptDisk({ ...req, version: result.version }, owner),
    ).rejects.toMatchObject({ code: 'STALE_DISK' });
    expect(service.getMetadata(doc.id, owner).diskVersion).toBe(req.baseline);
    const latest = await service.checkDisk(req, owner);
    if (latest.kind !== 'changed') throw Error('Expected next edit');
    expect((await service.adoptDisk({ ...req, version: latest.version }, owner)).text).toBe(
      'third!',
    );
    await expect(service.checkDisk(req, owner)).rejects.toMatchObject({ code: 'STALE_DISK' });
    await fs.unlink(filePath);
    expect(await service.checkDisk({ ...req, baseline: latest.version }, owner)).toEqual({
      kind: 'missing',
    });
  });

  it('rejects implicit saves and reloads into a redirected path after the original was moved', async () => {
    const folder = path.join(directory, 'watched'),
      other = path.join(directory, 'external');
    await fs.mkdir(folder);
    await fs.mkdir(other);
    const target = path.join(folder, 'opened.md'),
      outside = path.join(other, 'opened.md');
    await fs.writeFile(target, 'original');
    await fs.writeFile(outside, 'external contents');
    const service = new FileService();
    const doc = await service.openFile(target, owner);
    await fs.rename(folder, path.join(directory, 'moved'));
    await fs.symlink(other, folder, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(
      service.checkDisk({ id: doc.id, baseline: doc.diskVersion! }, owner),
    ).rejects.toMatchObject({ code: 'DISK_REDIRECT' });
    await expect(
      service.saveDocument(request(doc, { text: 'edited' }), owner),
    ).rejects.toMatchObject({ code: 'DISK_CONFLICT' });
    expect(await fs.readFile(outside, 'utf8')).toBe('external contents');
    await fs.unlink(folder);
  });

  it('refuses a second open document replacing the watched path', async () => {
    const service = new FileService();
    const other = path.join(directory, 'outside.md');
    await fs.writeFile(filePath, 'local');
    await fs.writeFile(other, 'different');
    const original = await service.openFile(filePath, owner);
    await service.openFile(other, owner + 1);
    await fs.unlink(filePath);
    await fs.link(other, filePath);
    await expect(
      service.checkDisk({ id: original.id, baseline: original.diskVersion! }, owner),
    ).rejects.toMatchObject({ code: 'DOCUMENT_ALREADY_OPEN' });
  });

  it('writes a verified copy without granting the destination as the current document', async () => {
    const root = path.join(directory, 'backups'),
      store = new BackupStore(root);
    const service = new FileService(undefined, store);
    const target = path.join(directory, 'copy.md');
    await fs.writeFile(filePath, 'old');
    await fs.writeFile(target, 'previous copy');
    const doc = await service.openFile(filePath, owner),
      before = service.getMetadata(doc.id, owner);
    const req = request(doc, { copyOnly: true, text: 'edited', revision: 5 });
    await expect(service.saveDocument(req, owner)).rejects.toMatchObject({
      code: 'SAVE_PATH_REQUIRED',
    });
    await expect(service.saveDocument(req, owner, filePath)).rejects.toMatchObject({
      code: 'COPY_IS_SOURCE',
    });
    const alias = path.join(directory, 'same-file.md');
    await fs.link(filePath, alias);
    await expect(service.saveDocument(req, owner, alias)).rejects.toMatchObject({
      code: 'COPY_IS_SOURCE',
    });
    await fs.unlink(alias);
    const fresh = await service.openFile(filePath, owner);
    expect(fresh.id).toBe(doc.id);
    const copy = await service.saveDocument(req, owner, target);
    expect(service.getMetadata(doc.id, owner)).toEqual(before);
    expect(await fs.readFile(filePath, 'utf8')).toBe('old');
    expect(await fs.readFile(target, 'utf8')).toBe('edited');
    const [version] = (await store.list(copy.path!)).entries;
    expect((await store.preview(copy.path!, version.id)).text).toBe('previous copy');
    const independent = await service.openFile(target, owner);
    expect(independent.id).not.toBe(doc.id);
    await expect(service.saveDocument(req, owner, target)).rejects.toMatchObject({
      code: 'DOCUMENT_ALREADY_OPEN',
    });
  });

  it('retains exactly the 30 latest previous byte sequences across queued writes and restarts', async () => {
    const root = path.join(directory, 'backups');
    const now = 1700000000000;
    const store = new BackupStore(root, () => now);
    const service = new FileService(undefined, store);
    const bytes = Buffer.from('\uFEFF原始\r\n\n末行\r');
    await fs.writeFile(filePath, bytes);
    const doc = await service.openFile(filePath, owner);
    const canonical = doc.path!;
    const folder = path.join(root, createHash('sha1').update(canonical).digest('hex'));
    await service.saveDocument(request(doc), owner);
    expect(await store.list(canonical)).toEqual({ entries: [], invalid: 0 });
    const update = (revision: number) =>
      service.saveDocument(
        request(doc, { revision, text: '内容' + revision, newlines: [] }),
        owner,
      );
    await update(2);
    expect(await fs.readFile(path.join(folder, now + '.md'))).toEqual(bytes);
    expect(await store.preview(canonical, String(now))).toMatchObject({
      bom: true,
      text: doc.text,
      newlines: doc.newlines,
    });
    await Promise.all(Array.from({ length: 34 }, (_, i) => update(i + 3)));
    const reloaded = new BackupStore(root);
    const { entries, invalid } = await reloaded.list(canonical);
    expect(invalid).toBe(0);
    expect(entries).toHaveLength(30);
    expect(await fs.readdir(folder)).toHaveLength(60);
    for (const [index, entry] of entries.entries()) {
      expect(entry.timestamp).toBe(now + 34 - index);
      expect((await reloaded.preview(canonical, entry.id)).text).toBe('内容' + (35 - index));
    }
    expect(await fs.readFile(filePath)).toEqual(Buffer.from('\uFEFF内容36'));
  }, 20000);

  it('backs up the overwritten Save As destination without assuming the source encoding', async () => {
    const store = new BackupStore(path.join(directory, 'backups'));
    const service = new FileService(undefined, store);
    const doc = service.newDocument(owner);
    await fs.writeFile(filePath, Buffer.from([0xe9]));
    const saved = await service.saveDocument(
      request(doc, { text: '新文档', saveAs: true }),
      owner,
      filePath,
    );
    const [old] = (await store.list(saved.path!)).entries;
    expect(old.encoding).toBeNull();
    expect((await store.preview(saved.path!, old.id, 'windows-1252')).text).toBe('é');
    expect(await fs.readFile(filePath, 'utf8')).toBe('新文档');
  });

  it('does not overwrite external edits or allow a revoked owner to commit while capturing', async () => {
    for (const mode of ['edit', 'revoke']) {
      await fs.writeFile(filePath, 'first');
      const service: FileService = new FileService(undefined, {
        capture: async () => {
          if (mode === 'edit') await fs.writeFile(filePath, 'outside');
          else service.releaseOwner(owner);
        },
      });
      const doc = await service.openFile(filePath, owner);
      await expect(
        service.saveDocument(request(doc, { text: 'replace' }), owner),
      ).rejects.toMatchObject({ code: mode === 'edit' ? 'DISK_CONFLICT' : 'DOCUMENT_OWNERSHIP' });
      expect(await fs.readFile(filePath, 'utf8')).toBe(mode === 'edit' ? 'outside' : 'first');
      expect(await fs.readdir(directory)).toEqual([path.basename(filePath)]);
    }
  });

  it('aborts on failed backup and never advances the saved baseline', async () => {
    await fs.writeFile(filePath, 'old');
    const service = new FileService(undefined, new BackupStore(filePath));
    const doc = await service.openFile(filePath, owner);
    await expect(service.saveDocument(request(doc, { text: 'new' }), owner)).rejects.toMatchObject({
      code: 'BACKUP_FAILED',
    });
    expect(await fs.readFile(filePath, 'utf8')).toBe('old');
    expect(service.getMetadata(doc.id, owner).diskVersion).toBe(doc.diskVersion);
    expect(await fs.readdir(directory)).toEqual([path.basename(filePath)]);
  });

  it('retries a failed replacement without evicting another version, and keeps incomplete records', async () => {
    const root = path.join(directory, 'backups');
    const store = new BackupStore(root);
    const rename = vi
      .fn(nativeFileSystem.rename)
      .mockRejectedValueOnce(new Error('replacement blocked'));
    const service = new FileService({ ...nativeFileSystem, rename }, store);
    await fs.writeFile(filePath, 'old');
    const doc = await service.openFile(filePath, owner);
    const save = () => service.saveDocument(request(doc, { text: 'new' }), owner);
    await expect(save()).rejects.toMatchObject({ code: 'FILE_WRITE_FAILED' });
    expect(await fs.readFile(filePath, 'utf8')).toBe('old');
    const first = await store.list(doc.path!);
    expect(first.entries).toHaveLength(1);
    await save();
    expect(await store.list(doc.path!)).toEqual(first);
    const folder = path.join(root, (await fs.readdir(root))[0]);
    const meta = path.join(folder, first.entries[0].id + '.json');
    await fs.writeFile(meta, '{');
    await store.capture(doc.path!, Buffer.from('another'), 'UTF-8');
    const { entries, invalid } = await store.list(doc.path!);
    expect(entries).toHaveLength(1);
    expect(invalid).toBe(1);
    expect(await fs.readFile(meta, 'utf8')).toBe('{');
    expect((await store.preview(doc.path!, entries[0].id)).text).toBe('another');
  });

  it('never follows a redirected version directory', async () => {
    const root = path.join(directory, 'backups'),
      external = path.join(directory, 'not-backups');
    await fs.mkdir(external);
    await fs.symlink(external, root, process.platform === 'win32' ? 'junction' : 'dir');
    const store = new BackupStore(root);
    await expect(store.capture(filePath, Buffer.from('text'), 'UTF-8')).rejects.toMatchObject({
      code: 'BACKUP_FAILED',
    });
    expect(await fs.readdir(external)).toEqual([]);
    await fs.unlink(root);
  });

  it('rejects version IDs with paths and disallows extra request keys', () => {
    const valid = { id: 'document', versionId: '1700000000000' };
    for (const input of [
      null,
      [],
      { ...valid, path: filePath },
      { ...valid, versionId: '../other' },
      { ...valid, encoding: 'base64' },
      { ...valid, id: 42 },
    ]) {
      expect(() => validateVersionRequest(input)).toThrow();
    }
    expect(validateVersionRequest(valid)).toMatchObject(valid);
  });

  it.each([
    ['UTF-8', false, ''],
    ['UTF-8', false, 'no trailing newline'],
    ['UTF-8', true, '中文\n末行'],
    ['UTF-16LE', true, '中文\r\n末行\r\n'],
    ['UTF-16BE', true, '中文\r末行'],
    ['GB18030', false, '中文\r\n第二行\n末行\r'],
    ['GBK', false, '中文\n末行'],
    ['windows-1252', false, 'Café €\r\nSecond\nLast\r'],
  ] as const)('unchanged %s BOM=%s saves are byte identical', async (encoding, bom, text) => {
    const original = encodeFile(text, encoding, bom);
    await fs.writeFile(filePath, original);
    const rename = vi.fn(nativeFileSystem.rename);
    const service = new FileService({ ...nativeFileSystem, rename });
    const document = await service.openFile(filePath, owner, encoding);
    const saved = await service.saveDocument(request(document), owner);
    expect(await fs.readFile(filePath)).toEqual(original);
    expect(saved).toMatchObject({ id: document.id, encoding, bom, revision: 1, cancelled: false });
    expect(rename).not.toHaveBeenCalled();
  });

  it('preserves mixed EOL offsets, BOM and legacy encoding after editing', async () => {
    await fs.writeFile(filePath, encodeFile('中文\r\nsecond\nlast\r', 'GB18030', false));
    const service = new FileService();
    const document = await service.openFile(filePath, owner, 'GB18030');
    const saved = await service.saveDocument(
      request(document, { text: `${document.text}新行` }),
      owner,
    );
    expect(await fs.readFile(filePath)).toEqual(
      encodeFile('中文\r\nsecond\nlast\r新行', 'GB18030', false),
    );
    expect(saved.defaultLineEnding).toBe(document.defaultLineEnding);
  });

  it('writes BOM and each newline type in an explicitly converted save', async () => {
    await fs.writeFile(filePath, 'a\nb\n');
    const service = new FileService();
    const document = await service.openFile(filePath, owner);
    await service.saveDocument(
      request(document, {
        encoding: 'UTF-16BE',
        bom: true,
        defaultLineEnding: 'CRLF',
        newlines: document.newlines.map((entry) => ({ ...entry, ending: 'CRLF' })),
      }),
      owner,
    );
    expect(await fs.readFile(filePath)).toEqual(encodeFile('a\r\nb\r\n', 'UTF-16BE', true));
  });

  it('creates a new document only at the path granted by its main-process caller', async () => {
    const service = new FileService();
    const document = service.newDocument(owner);
    await expect(service.saveDocument(request(document), owner)).rejects.toMatchObject({
      code: 'SAVE_PATH_REQUIRED',
    });
    const saved = await service.saveDocument(
      request(document, { text: 'new text' }),
      owner,
      filePath,
    );
    expect(saved.path).toBe(await fs.realpath(filePath));
    expect(await fs.readFile(filePath, 'utf8')).toBe('new text');
    expect(service.getMetadata(document.id, owner).path).toBe(saved.path);
  });

  it('rejects wrong owners for read, save and release', async () => {
    await fs.writeFile(filePath, 'original');
    const service = new FileService();
    const document = await service.openFile(filePath, owner);
    expect(() => service.getMetadata(document.id, 99)).toThrow(/没有访问/);
    expect(() => service.releaseDocument(document.id, 99)).toThrow(/没有访问/);
    await expect(
      service.saveDocument(request(document, { text: 'evil' }), 99),
    ).rejects.toMatchObject({ code: 'DOCUMENT_OWNERSHIP' });
    await expect(service.openFile(filePath, 99)).rejects.toMatchObject({
      code: 'DOCUMENT_OWNERSHIP',
    });
    expect(await fs.readFile(filePath, 'utf8')).toBe('original');
  });

  it.each(['ino', 'dev'] as const)(
    'keeps distinct exact %s values independent above Number precision',
    async (field) => {
      const second = path.join(directory, 'other.md');
      await fs.writeFile(filePath, 'first independent');
      await fs.writeFile(second, 'second independent');
      const firstId = 37154696926520597n;
      const secondId = 37154696926520599n;
      expect(Number(firstId)).toBe(Number(secondId));
      const service = new FileService({
        ...nativeFileSystem,
        stat: async (target) => {
          const stats = await nativeFileSystem.stat(target);
          return Object.assign(stats, {
            dev: 1n,
            ino: 9n,
            [field]: path.basename(target) === path.basename(filePath) ? firstId : secondId,
          });
        },
      });
      const first = await service.openFile(filePath, owner);
      const other = await service.openFile(second, owner);
      expect(first.id).not.toBe(other.id);
      expect([first.text, other.text]).toEqual(['first independent', 'second independent']);
      await service.saveDocument(request(first, { text: 'first changed' }), owner);
      expect(await fs.readFile(second, 'utf8')).toBe('second independent');
      await service.saveDocument(request(other, { text: 'second changed' }), owner);
      expect(await fs.readFile(filePath, 'utf8')).toBe('first changed');
      expect(await fs.readFile(second, 'utf8')).toBe('second changed');
    },
  );

  it('retries a read when only nanosecond metadata changes between the two snapshots', async () => {
    await fs.writeFile(filePath, 'stable bytes');
    let statsRead = 0;
    let bytesRead = 0;
    const service = new FileService({
      ...nativeFileSystem,
      stat: async (target) => {
        const stats = await nativeFileSystem.stat(target);
        if (++statsRead === 2) stats.mtimeNs += 1n;
        return stats;
      },
      readFile: async (target) => {
        bytesRead++;
        return nativeFileSystem.readFile(target);
      },
    });
    expect((await service.openFile(filePath, owner)).text).toBe('stable bytes');
    expect(bytesRead).toBe(2);
    expect(statsRead).toBe(4);
  });

  it('allows repeated saves when only timestamps drift, including during flush', async () => {
    await fs.writeFile(filePath, 'stable original');
    let offset = 0n;
    const service = new FileService({
      ...nativeFileSystem,
      stat: async (target) => {
        const stats = await nativeFileSystem.stat(target);
        stats.ctimeNs += offset;
        if (offset && ++reads % 2 === 0) offset++;
        return stats;
      },
    });
    let reads = 0;
    const document = await service.openFile(filePath, owner);
    offset = 1n;
    for (let revision = 1; revision <= 3; revision++) {
      await service.saveDocument(request(document, { revision, text: 'new text' }), owner);
    }
    expect(await fs.readFile(filePath, 'utf8')).toBe('new text');
  });

  it('does not replace a different file that happens to have identical bytes', async () => {
    await fs.writeFile(filePath, 'stable original');
    const service = new FileService();
    const document = await service.openFile(filePath, owner);
    const replacement = path.join(directory, 'other.md');
    await fs.writeFile(replacement, 'stable original');
    await fs.rename(replacement, filePath);
    await expect(
      service.saveDocument(request(document, { text: 'new text' }), owner),
    ).rejects.toMatchObject({ code: 'DISK_CONFLICT' });
    expect(await fs.readFile(filePath, 'utf8')).toBe('stable original');
  });

  it('deduplicates aliases by actual file identity and releases capabilities', async () => {
    await fs.writeFile(filePath, 'original');
    const alias = path.join(directory, 'hardlink.md');
    await fs.link(filePath, alias);
    const service = new FileService();
    const document = await service.openFile(filePath, owner);
    expect((await service.openFile(alias, owner)).id).toBe(document.id);
    service.releaseOwner(owner);
    expect(() => service.getMetadata(document.id, owner)).toThrow(/没有访问/);
    expect((await service.openFile(alias, 99)).id).not.toBe(document.id);
  });

  it('refuses save-as over a file owned by another document', async () => {
    await fs.writeFile(filePath, 'occupied');
    const service = new FileService();
    await service.openFile(filePath, owner);
    const fresh = service.newDocument(owner);
    await expect(
      service.saveDocument(request(fresh, { text: 'replacement', saveAs: true }), owner, filePath),
    ).rejects.toMatchObject({ code: 'DOCUMENT_ALREADY_OPEN' });
    expect(await fs.readFile(filePath, 'utf8')).toBe('occupied');
  });

  it('does not overwrite a file changed or deleted after opening', async () => {
    await fs.writeFile(filePath, 'original');
    const service = new FileService();
    const document = await service.openFile(filePath, owner);
    await fs.writeFile(filePath, 'external');
    await expect(
      service.saveDocument(request(document, { text: 'local' }), owner),
    ).rejects.toMatchObject({ code: 'DISK_CONFLICT' });
    expect(await fs.readFile(filePath, 'utf8')).toBe('external');
    await fs.unlink(filePath);
    await expect(
      service.saveDocument(request(document, { text: 'local' }), owner),
    ).rejects.toMatchObject({ code: 'DISK_CONFLICT' });
    await expect(fs.stat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rechecks the disk after flush and keeps a change made during saving', async () => {
    await fs.writeFile(filePath, 'original');
    const io: FileSystemOperations = {
      ...nativeFileSystem,
      open: async (temporary, flags, mode) => {
        const handle = await fs.open(temporary, flags, mode);
        const sync = handle.sync.bind(handle);
        vi.spyOn(handle, 'sync').mockImplementation(async () => {
          await sync();
          await fs.writeFile(filePath, 'external during save');
        });
        return handle;
      },
    };
    const service = new FileService(io);
    const document = await service.openFile(filePath, owner);
    await expect(
      service.saveDocument(request(document, { text: 'local' }), owner),
    ).rejects.toMatchObject({ code: 'DISK_CONFLICT' });
    expect(await fs.readFile(filePath, 'utf8')).toBe('external during save');
    expect(await fs.readdir(directory)).toEqual([path.basename(filePath)]);
  });

  it.each(['open', 'writeFile', 'sync', 'rename'] as const)(
    'keeps the original and removes temporary files when %s fails',
    async (failure) => {
      await fs.writeFile(filePath, 'original');
      const io: FileSystemOperations = {
        ...nativeFileSystem,
        open: async (temporary, flags, mode) => {
          if (failure === 'open') throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
          const handle = await fs.open(temporary, flags, mode);
          if (failure === 'writeFile')
            vi.spyOn(handle, 'writeFile').mockRejectedValue(
              Object.assign(new Error('disk full'), { code: 'ENOSPC' }),
            );
          if (failure === 'sync')
            vi.spyOn(handle, 'sync').mockRejectedValue(
              Object.assign(new Error('flush failed'), { code: 'EIO' }),
            );
          return handle;
        },
        rename: async (source, target) => {
          if (failure === 'rename') throw Object.assign(new Error('occupied'), { code: 'EPERM' });
          await fs.rename(source, target);
        },
      };
      const service = new FileService(io);
      const document = await service.openFile(filePath, owner);
      const originalMetadata = service.getMetadata(document.id, owner);
      await expect(
        service.saveDocument(request(document, { text: 'edited' }), owner),
      ).rejects.toMatchObject({ code: 'FILE_WRITE_FAILED' });
      expect(await fs.readFile(filePath, 'utf8')).toBe('original');
      expect(service.getMetadata(document.id, owner)).toEqual(originalMetadata);
      expect(await fs.readdir(directory)).toEqual([path.basename(filePath)]);
    },
  );

  it('flushes an exclusive same-directory temporary file before replacing, never unlinks the target', async () => {
    await fs.writeFile(filePath, 'original');
    const operations: string[] = [];
    const io: FileSystemOperations = {
      ...nativeFileSystem,
      open: async (temporary, flags, mode) => {
        expect(path.dirname(temporary)).toBe(directory);
        expect(flags).toBe('wx');
        const handle = await fs.open(temporary, flags, mode);
        const write = handle.writeFile.bind(handle);
        const sync = handle.sync.bind(handle);
        vi.spyOn(handle, 'writeFile').mockImplementation(async (bytes) => {
          operations.push('write');
          await write(bytes);
        });
        vi.spyOn(handle, 'sync').mockImplementation(async () => {
          operations.push('flush');
          await sync();
        });
        return handle;
      },
      rename: async (source, target) => {
        operations.push('rename');
        await fs.rename(source, target);
      },
      unlink: async (target) => {
        expect(target).not.toBe(filePath);
        await fs.unlink(target);
      },
    };
    const service = new FileService(io);
    const document = await service.openFile(filePath, owner);
    await service.saveDocument(request(document, { text: 'new' }), owner);
    expect(operations).toEqual(['write', 'flush', 'rename']);
    expect(await fs.readFile(filePath, 'utf8')).toBe('new');
  });

  it.runIf(process.platform === 'win32')(
    'retries transient replacement failures using the same flushed file',
    async () => {
      await fs.writeFile(filePath, 'original');
      const attempts: string[] = [];
      const service = new FileService({
        ...nativeFileSystem,
        rename: async (source, target) => {
          attempts.push(source);
          if (attempts.length < 3) throw Object.assign(new Error('busy'), { code: 'EPERM' });
          await fs.rename(source, target);
        },
      });
      const document = await service.openFile(filePath, owner);
      await service.saveDocument(request(document, { text: 'new' }), owner);
      expect(attempts).toHaveLength(3);
      expect(new Set(attempts).size).toBe(1);
      expect(await fs.readFile(filePath, 'utf8')).toBe('new');
      expect(await fs.readdir(directory)).toEqual([path.basename(filePath)]);
    },
  );

  it.runIf(process.platform === 'win32')(
    'rechecks external changes before retrying a blocked replacement',
    async () => {
      await fs.writeFile(filePath, 'original');
      const rename = vi.fn(async () => {
        await fs.writeFile(filePath, 'external version');
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      });
      const service = new FileService({ ...nativeFileSystem, rename });
      const document = await service.openFile(filePath, owner);
      await expect(
        service.saveDocument(request(document, { text: 'new' }), owner),
      ).rejects.toMatchObject({
        code: 'DISK_CONFLICT',
      });
      expect(rename).toHaveBeenCalledTimes(1);
      expect(await fs.readFile(filePath, 'utf8')).toBe('external version');
      expect(await fs.readdir(directory)).toEqual([path.basename(filePath)]);
    },
  );

  it.runIf(process.platform === 'win32')(
    'bounds permanent Windows replacement failures and preserves the original',
    async () => {
      await fs.writeFile(filePath, 'original');
      const rename = vi.fn(async () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      });
      const service = new FileService({ ...nativeFileSystem, rename });
      const document = await service.openFile(filePath, owner);
      await expect(
        service.saveDocument(request(document, { text: 'new' }), owner),
      ).rejects.toMatchObject({
        code: 'FILE_WRITE_FAILED',
      });
      expect(rename).toHaveBeenCalledTimes(4);
      expect(await fs.readFile(filePath, 'utf8')).toBe('original');
      expect(await fs.readdir(directory)).toEqual([path.basename(filePath)]);
    },
  );

  it('reports a committed but unverifiable save without falsely claiming that old bytes remain', async () => {
    await fs.writeFile(filePath, 'original');
    let committed = false;
    const service = new FileService({
      ...nativeFileSystem,
      rename: async (source, target) => {
        await fs.rename(source, target);
        committed = true;
      },
      stat: async (target) => {
        if (committed) throw Object.assign(new Error('verification blocked'), { code: 'EACCES' });
        return fs.stat(target, { bigint: true });
      },
    });
    const document = await service.openFile(filePath, owner);
    await expect(
      service.saveDocument(request(document, { text: 'new' }), owner),
    ).rejects.toMatchObject({ code: 'SAVE_VERIFICATION_FAILED' });
    expect(await fs.readFile(filePath, 'utf8')).toBe('new');
    expect(service.getMetadata(document.id, owner).diskVersion).toBe(document.diskVersion);
  });

  it('serializes concurrent saves and acknowledges the exact immutable submitted revision', async () => {
    await fs.writeFile(filePath, 'original');
    const started = gate();
    const resume = gate();
    let saves = 0;
    const io: FileSystemOperations = {
      ...nativeFileSystem,
      open: async (temporary, flags, mode) => {
        const handle = await fs.open(temporary, flags, mode);
        const sync = handle.sync.bind(handle);
        vi.spyOn(handle, 'sync').mockImplementation(async () => {
          saves += 1;
          if (saves === 1) {
            started.resolve();
            await resume.promise;
          }
          await sync();
        });
        return handle;
      },
    };
    const service = new FileService(io);
    const document = await service.openFile(filePath, owner);
    const submitted = request(document, { text: 'first', revision: 1 });
    const first = service.saveDocument(submitted, owner);
    await started.promise;
    submitted.text = 'mutated after submit';
    const second = service.saveDocument(request(document, { text: 'second', revision: 2 }), owner);
    expect(saves).toBe(1);
    resume.resolve();
    expect((await first).revision).toBe(1);
    expect((await second).revision).toBe(2);
    expect(await fs.readFile(filePath, 'utf8')).toBe('second');
    await expect(
      service.saveDocument(request(document, { text: 'old', revision: 1 }), owner),
    ).rejects.toMatchObject({ code: 'STALE_REVISION' });
  });

  it('rejects a released capability while a write is in progress', async () => {
    await fs.writeFile(filePath, 'original');
    const started = gate();
    const resume = gate();
    const service = new FileService({
      ...nativeFileSystem,
      open: async (temporary, flags, mode) => {
        const handle = await fs.open(temporary, flags, mode);
        const sync = handle.sync.bind(handle);
        vi.spyOn(handle, 'sync').mockImplementation(async () => {
          started.resolve();
          await resume.promise;
          await sync();
        });
        return handle;
      },
    });
    const document = await service.openFile(filePath, owner);
    const pending = service.saveDocument(request(document, { text: 'changed' }), owner);
    await started.promise;
    service.releaseDocument(document.id, owner);
    resume.resolve();
    await expect(pending).rejects.toMatchObject({ code: 'DOCUMENT_OWNERSHIP' });
    expect(await fs.readFile(filePath, 'utf8')).toBe('original');
  });

  it('fails an unrepresentable legacy edit before opening a temporary file', async () => {
    await fs.writeFile(filePath, encodeFile('中文', 'GBK', false));
    const open = vi.fn(nativeFileSystem.open);
    const service = new FileService({ ...nativeFileSystem, open });
    const document = await service.openFile(filePath, owner, 'GBK');
    await expect(
      service.saveDocument(request(document, { text: '中文 😀' }), owner),
    ).rejects.toMatchObject({ code: 'ENCODING_UNREPRESENTABLE' });
    expect(open).not.toHaveBeenCalled();
    expect(await fs.readFile(filePath)).toEqual(encodeFile('中文', 'GBK', false));
  });

  it.runIf(process.platform === 'win32')(
    'keeps a real Windows read-only target unchanged',
    async () => {
      await fs.writeFile(filePath, 'read only');
      await fs.chmod(filePath, 0o444);
      const service = new FileService();
      const document = await service.openFile(filePath, owner);
      await expect(
        service.saveDocument(request(document, { text: 'attempt' }), owner),
      ).rejects.toMatchObject({ code: 'FILE_WRITE_FAILED' });
      expect(await fs.readFile(filePath, 'utf8')).toBe('read only');
    },
  );
});
