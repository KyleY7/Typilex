import { tr } from '../../shared/i18n';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { DocumentError } from '../../shared/contracts';
import type {
  FolderRoot,
  FolderReference,
  FolderFilter,
  FolderReadRequest,
  FolderListing,
} from '../../shared/folders';
import type { DirectoryReader } from './directory-reader';

const byName = new Intl.Collator('en', { numeric: true });

interface RootRecord {
  root: FolderRoot;
  owner: number;
  identity: string;
}
function invalid(): never {
  throw new DocumentError('INVALID_FOLDER_REQUEST', tr('文件夹请求无效。'));
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
export function validateFolderReference(value: unknown, read = false): FolderReference {
  const data = object(value);
  if (
    Object.keys(data).some(
      (key) => !['rootId', 'segments', ...(read ? ['filter'] : [])].includes(key),
    ) ||
    typeof data.rootId !== 'string' ||
    data.rootId.length > 128 ||
    !data.rootId ||
    !Array.isArray(data.segments) ||
    data.segments.length > 256
  )
    invalid();
  const segments = data.segments.map((segment: unknown) => {
    if (
      typeof segment !== 'string' ||
      !segment ||
      segment === '.' ||
      segment === '..' ||
      segment.length > 255 ||
      segment.includes('\0') ||
      segment.includes('/') ||
      (process.platform === 'win32' && /[\\:]/.test(segment))
    )
      invalid();
    return segment;
  });
  return { rootId: data.rootId, segments };
}
export function validateFolderRead(value: unknown): FolderReadRequest {
  const reference = validateFolderReference(value, true);
  const filter = object(object(value).filter);
  if (filter.mode === 'normal' || filter.mode === 'all') {
    if (Object.keys(filter).some((key) => key !== 'mode')) invalid();
    return { ...reference, filter: { mode: filter.mode } };
  }
  if (
    filter.mode !== 'glob' ||
    typeof filter.pattern !== 'string' ||
    filter.pattern.length > 1024 ||
    filter.pattern.includes('\0') ||
    Object.keys(filter).some((key) => !['mode', 'pattern'].includes(key))
  )
    invalid();
  return { ...reference, filter: { mode: 'glob', pattern: filter.pattern } };
}
function within(root: string, target: string): boolean {
  // Strict canonical spelling avoids granting a sibling that differs only in case.
  return target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}

/** A native folder choice grants one owner-scoped root; renderer paths never grant authority. */
export class FolderService {
  private readonly roots = new Map<string, RootRecord>();
  constructor(private readonly readDirectory: DirectoryReader) {}

  async grant(directory: string, owner: number): Promise<FolderRoot> {
    if (!Number.isSafeInteger(owner) || owner < 0) invalid();
    const canonical = await fs.realpath(directory);
    const stat = await fs.stat(canonical, { bigint: true });
    if (!stat.isDirectory()) throw new DocumentError('NOT_DIRECTORY', tr('请选择文件夹。'));
    const root: FolderRoot = {
      id: randomUUID(),
      path: canonical,
      name: path.basename(canonical) || canonical,
    };
    this.releaseOwner(owner);
    this.roots.set(root.id, { root, owner, identity: `${stat.dev}:${stat.ino}` });
    return { ...root };
  }
  releaseOwner(owner: number): void {
    for (const [id, record] of this.roots) if (record.owner === owner) this.roots.delete(id);
  }
  private owned(id: string, owner: number): RootRecord {
    const record = this.roots.get(id);
    if (!record || record.owner !== owner)
      throw new DocumentError('FOLDER_NOT_GRANTED', tr('此文件夹未授权或已关闭，请重新选择。'));
    return record;
  }
  private async resolve(
    reference: FolderReference,
    owner: number,
  ): Promise<{ record: RootRecord; file: string }> {
    const { rootId, segments } = validateFolderReference(reference);
    const record = this.owned(rootId, owner);
    const rootPath = await fs.realpath(record.root.path);
    const stat = await fs.stat(rootPath, { bigint: true });
    if (rootPath !== record.root.path || `${stat.dev}:${stat.ino}` !== record.identity)
      throw new DocumentError('FOLDER_CHANGED', tr('所选文件夹已被替换，请重新选择。'));
    const file = await fs.realpath(path.join(record.root.path, ...segments));
    if (!within(record.root.path, file))
      throw new DocumentError(
        'FOLDER_OUTSIDE_ROOT',
        tr('链接指向所选文件夹之外，无法通过文件树访问。'),
      );
    if (this.owned(rootId, owner) !== record)
      throw new DocumentError('FOLDER_NOT_GRANTED', tr('此文件夹已关闭。'));
    return { record, file };
  }
  async entry(reference: FolderReference, owner: number) {
    if (process.platform === 'win32' && reference.segments.some((s) => /[. ]$/u.test(s))) invalid();
    const { record, file } = await this.resolve(reference, owner);
    if (path.join(record.root.path, ...reference.segments) !== file)
      throw new DocumentError('UNSAFE_PATH', tr('无法修改链接或非规范路径，请刷新后重试。'));
    return file;
  }
  changes(from: string, to?: string) {
    const updates = new Map<number, FolderRoot | null>();
    for (const [key, record] of this.roots) {
      const root = record.root.path;
      if (within(from, root)) {
        if (to) {
          const file = path.join(to, path.relative(from, root));
          record.root = { ...record.root, path: file, name: path.basename(file) };
          updates.set(record.owner, { ...record.root });
        } else {
          this.roots.delete(key);
          updates.set(record.owner, null);
        }
      } else if (within(root, from) || (to && within(root, to)))
        updates.set(record.owner, { ...record.root });
    }
    return updates;
  }

  async file(reference: FolderReference, owner: number): Promise<string> {
    const { file, record } = await this.resolve(reference, owner);
    if (!(await fs.stat(file)).isFile())
      throw new DocumentError('NOT_FILE', tr('请选择普通文件。'));
    this.owned(record.root.id, owner);
    return file;
  }
  async list(request: FolderReadRequest, owner: number): Promise<FolderListing> {
    const parsed = validateFolderRead(request);
    const { record, file } = await this.resolve(
      { rootId: parsed.rootId, segments: parsed.segments },
      owner,
    );
    const listing = await this.readDirectory(file);
    const ancestors = new Set<string>();
    if (listing.entries.some((entry) => entry.link))
      for (let length = 0; length <= parsed.segments.length; length++)
        ancestors.add(
          await fs.realpath(path.join(record.root.path, ...parsed.segments.slice(0, length))),
        );
    const entries = [];
    for (const entry of listing.entries) {
      const segments = [...parsed.segments, entry.name];
      let kind = entry.kind,
        accessible = kind !== 'other';
      if (entry.link) {
        try {
          const target = await this.resolve({ rootId: parsed.rootId, segments }, owner);
          const stat = await fs.stat(target.file);
          kind = stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : 'other';
          accessible = kind !== 'other' && !(kind === 'directory' && ancestors.has(target.file));
        } catch {
          accessible = false;
        }
      }
      if (this.matches(parsed.filter, entry.hidden, kind, segments))
        entries.push({
          name: entry.name,
          segments,
          kind,
          hidden: entry.hidden,
          accessible,
          link: entry.link,
        });
    }
    if (this.owned(parsed.rootId, owner) !== record)
      throw new DocumentError('FOLDER_NOT_GRANTED', tr('此文件夹已关闭。'));
    entries.sort(
      (left, right) =>
        Number(right.kind === 'directory') - Number(left.kind === 'directory') ||
        byName.compare(left.name, right.name),
    );
    return { entries, truncated: listing.truncated };
  }
  private matches(
    filter: FolderFilter,
    hidden: boolean,
    kind: string,
    segments: string[],
  ): boolean {
    if (filter.mode !== 'glob') return filter.mode === 'all' || !hidden;
    return kind === 'directory' || path.posix.matchesGlob(segments.join('/'), filter.pattern);
  }
}
