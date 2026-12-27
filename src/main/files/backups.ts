import { tr } from '../../shared/i18n';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { DocumentError } from '../../shared/contracts';
import {
  versionEncodings,
  type VersionRequest,
  type VersionEntry,
  type VersionPreview,
  type VersionList,
} from '../../shared/versions';
import { parseLineEndings } from '../../shared/eol';
import { decodeFile } from './encoding';

const idPattern = /^[0-9]{13,16}$/;
const pathKey = (file: string) => createHash('sha1').update(file, 'utf8').digest('hex');
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const missing = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
const corrupted = () =>
  new DocumentError('BACKUP_CORRUPT', tr('历史版本不完整或校验失败，已保留原有文件。'));

export function validateVersionRequest(value: unknown): VersionRequest {
  const invalid = () => new DocumentError('INVALID_ARGUMENT', tr('历史版本请求无效。'));
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !['id', 'versionId', 'encoding'].includes(key))
  )
    throw invalid();
  const { id, versionId, encoding } = value as Record<string, unknown>;
  if (
    typeof id !== 'string' ||
    !id ||
    id.length > 128 ||
    typeof versionId !== 'string' ||
    !idPattern.test(versionId) ||
    (encoding !== undefined &&
      (typeof encoding !== 'string' || !versionEncodings.includes(encoding)))
  )
    throw invalid();
  return { id, versionId, encoding };
}

async function flushed(file: string, bytes: Buffer) {
  const handle = await fs.open(file, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    await fs.unlink(file).catch(() => undefined);
    throw error;
  }
}
async function regular(file: string) {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.isSymbolicLink()) throw corrupted();
  return info;
}

/** Serializes versions per canonical path. Only the main process supplies paths or raw bytes. */
export class BackupStore {
  private readonly queues = new Map<string, Promise<void>>();
  constructor(
    private readonly root: string,
    private readonly now: () => number = Date.now,
  ) {}
  private queued<T>(file: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(file) ?? Promise.resolve();
    const result = previous.then(task);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(file, tail);
    void tail.then(() => {
      if (this.queues.get(file) === tail) this.queues.delete(file);
    });
    return result;
  }
  private async directory(file: string, create: boolean) {
    if (!path.isAbsolute(file)) throw corrupted();
    const folder = path.join(this.root, pathKey(file));
    for (const location of [this.root, folder]) {
      if (create) await fs.mkdir(location, { recursive: true, mode: 0o700 });
      const info = await fs.lstat(location);
      if (!info.isDirectory() || info.isSymbolicLink()) throw corrupted();
    }
    return folder;
  }
  private async ids(folder: string) {
    return (await fs.readdir(folder))
      .filter((name) => name.endsWith('.md') && idPattern.test(name.slice(0, -3)))
      .map((name) => name.slice(0, -3))
      .sort((a, b) => Number(b) - Number(a));
  }
  private async entry(folder: string, id: string): Promise<VersionEntry> {
    if (!idPattern.test(id)) throw corrupted();
    const meta = path.join(folder, id + '.json'),
      data = path.join(folder, id + '.md');
    if ((await regular(meta)).size > 4096) throw corrupted();
    const value = JSON.parse(await fs.readFile(meta, 'utf8'));
    if (
      value?.schema !== 1 ||
      value.id !== id ||
      value.timestamp !== Number(id) ||
      !Number.isSafeInteger(value.timestamp) ||
      value.timestamp > 8640000000000000 ||
      typeof value.digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.digest) ||
      (value.encoding !== null &&
        (typeof value.encoding !== 'string' || !value.encoding || value.encoding.length > 80)) ||
      value.bytes !== (await regular(data)).size
    )
      throw corrupted();
    return {
      id,
      timestamp: value.timestamp,
      bytes: value.bytes,
      digest: value.digest,
      encoding: value.encoding,
    };
  }
  async list(file: string): Promise<VersionList> {
    return this.queued(file, async () => {
      let folder;
      try {
        folder = await this.directory(file, false);
      } catch (error) {
        if (missing(error)) return { entries: [], invalid: 0 };
        throw corrupted();
      }
      const entries: VersionEntry[] = [];
      let invalid = 0;
      for (const id of await this.ids(folder)) {
        try {
          entries.push(await this.entry(folder, id));
        } catch {
          invalid++;
        }
      }
      return { entries, invalid };
    });
  }
  async preview(file: string, id: string, encoding?: string): Promise<VersionPreview> {
    return this.queued(file, async () => {
      let entry: VersionEntry, bytes: Buffer;
      try {
        const folder = await this.directory(file, false);
        entry = await this.entry(folder, id);
        bytes = await fs.readFile(path.join(folder, id + '.md'));
        if (digest(bytes) !== entry.digest) throw corrupted();
      } catch {
        throw corrupted();
      }
      const decoded = decodeFile(bytes, encoding ?? entry.encoding ?? undefined);
      return { entry, ...decoded, ...parseLineEndings(decoded.text) };
    });
  }
  capture(file: string, bytes: Buffer, encoding: string | null): Promise<void> {
    const snapshot = Buffer.from(bytes);
    return this.queued(file, async () => {
      try {
        const folder = await this.directory(file, true),
          ids = await this.ids(folder);
        const sum = digest(snapshot);
        // A failed document replacement may be retried. Reuse only a verified, identical copy.
        if (ids.length) {
          const latest = await this.entry(folder, ids[0]).catch(() => null);
          if (
            latest?.digest === sum &&
            latest.encoding === encoding &&
            snapshot.equals(await fs.readFile(path.join(folder, latest.id + '.md')))
          ) {
            await this.prune(folder, ids);
            return;
          }
        }
        const names = await fs.readdir(folder);
        const last = names.reduce(
          (max, name) =>
            name.endsWith('.json') && idPattern.test(name.slice(0, -5))
              ? Math.max(max, Number(name.slice(0, -5)))
              : max,
          Number(ids[0] ?? 0),
        );
        const timestamp = Math.max(this.now(), last + 1);
        const id = String(timestamp);
        if (!idPattern.test(id) || !Number.isSafeInteger(timestamp) || timestamp > 8640000000000000)
          throw corrupted();
        const meta = path.join(folder, id + '.json'),
          data = path.join(folder, id + '.md');
        const tmp = path.join(folder, '.version-' + randomUUID() + '.tmp');
        const details = { schema: 1, id, timestamp, encoding, bytes: snapshot.length, digest: sum };
        await flushed(tmp, snapshot);
        try {
          // Exclusive metadata reserves the timestamp. The Markdown name appears only after flush.
          await flushed(meta, Buffer.from(JSON.stringify(details)));
          await fs.rename(tmp, data);
        } catch (error) {
          await fs.unlink(tmp).catch(() => undefined);
          throw error;
        }
        await this.prune(folder, [id, ...ids]);
      } catch {
        throw new DocumentError(
          'BACKUP_FAILED',
          tr('无法保存或整理历史版本，未覆盖原文件。请检查备份目录和可用空间。'),
        );
      }
    });
  }
  async versionCandidates() {
    try {
      const stat = await fs.lstat(this.root);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw corrupted();
      const keys = new Set(
        (await fs.readdir(this.root)).filter((name) => /^[0-9a-f]{40}$/.test(name)),
      );
      return keys.size ? (file: string) => keys.has(pathKey(file)) : null;
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    }
  }
  async hasVersions(file: string) {
    try {
      return (await this.ids(await this.directory(file, false))).length > 0;
    } catch (error) {
      if (missing(error)) return false;
      throw error;
    }
  }

  relocate(from: string, to: string): Promise<void> {
    if (from === to) return Promise.resolve();
    return this.queued(from, () =>
      this.queued(to, async () => {
        if (!(await this.hasVersions(from))) return;
        const source = await this.directory(from, false),
          target = await this.directory(to, true);
        const ids = await this.ids(source);
        const existing = await this.ids(target);
        const reserved = new Set(existing);
        for (const id of ids) {
          const entry = await this.entry(source, id);
          const data = path.join(source, id + '.md');
          if (digest(await fs.readFile(data)) !== entry.digest) throw corrupted();
          let next = id;
          while (reserved.has(next)) {
            const previous = await this.entry(target, next);
            const old = await fs.stat(data, { bigint: true }),
              other = await fs.stat(path.join(target, next + '.md'), { bigint: true });
            if (old.dev === other.dev && old.ino === other.ino && entry.digest === previous.digest)
              break;
            next = String(Number(next) + 1);
          }
          if (!reserved.has(next)) {
            const metadata = path.join(target, next + '.json');
            const details = { ...entry, schema: 1, id: next, timestamp: Number(next) };
            try {
              await flushed(metadata, Buffer.from(JSON.stringify(details)));
            } catch (error) {
              if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST'))
                throw error;
              await regular(metadata);
              const old = JSON.parse(await fs.readFile(metadata, 'utf8'));
              if (
                old.id !== next ||
                old.digest !== entry.digest ||
                old.encoding !== entry.encoding ||
                old.bytes !== entry.bytes
              )
                throw corrupted();
            }
            await fs.link(data, path.join(target, next + '.md'));
            reserved.add(next);
          }
          await fs.unlink(data);
          await fs.unlink(path.join(source, id + '.json'));
        }
        await this.prune(target, await this.ids(target));
      }),
    );
  }

  private async prune(folder: string, ids: string[]) {
    if (ids.length <= 30) return;
    let kept = 0;
    for (const old of ids) {
      let item;
      try {
        item = await this.entry(folder, old);
      } catch {
        continue;
      }
      if (++kept <= 30) continue;
      const file = path.join(folder, old + '.md');
      if (digest(await fs.readFile(file)) !== item.digest) continue;
      await fs.unlink(file);
      await fs.unlink(path.join(folder, old + '.json'));
    }
  }
}
