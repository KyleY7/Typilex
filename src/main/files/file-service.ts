import { tr } from '../../shared/i18n';
import { withinPath, remap, type EntryInfo } from './path-actions';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import {
  DocumentError,
  type DocumentMetadata,
  type OpenedDocument,
  type SaveRequest,
  type SavedDocument,
} from '../../shared/contracts';
import { parseLineEndings, serializeLineEndings } from '../../shared/eol';
import { canonicalEncoding, decodeFile, encodeFile } from './encoding';
import type { BackupStore } from './backups';
import type { DiskRequest, AdoptDiskRequest, DiskStatus } from '../../shared/disk-change';

/** Injectable filesystem boundary allows real write/flush/rename failures to be tested. */
export interface FileSystemOperations {
  readFile(filePath: string): Promise<Buffer>;
  stat(filePath: string): Promise<BigIntStats>;
  realpath(filePath: string): Promise<string>;
  open(filePath: string, flags: string, mode?: number): Promise<FileHandle>;
  rename(source: string, target: string): Promise<void>;
  unlink(filePath: string): Promise<void>;
}

export const nativeFileSystem: FileSystemOperations = {
  readFile: (filePath) => fs.readFile(filePath),
  stat: (filePath) => fs.stat(filePath, { bigint: true }),
  realpath: (filePath) => fs.realpath(filePath),
  open: (filePath, flags, mode) => fs.open(filePath, flags, mode),
  rename: (source, target) => fs.rename(source, target),
  unlink: (filePath) => fs.unlink(filePath),
};

interface DiskSnapshot {
  bytes: Buffer;
  version: string;
  stats: BigIntStats;
  identity: string;
}

interface DocumentRecord {
  transferring?: boolean;
  ownershipEpoch: number;
  owner: number;
  opened: OpenedDocument;
  bytes: Buffer;
  rawText: string;
  identity: string | null;
  savedRevision: number;
  openTimings: FileOpenTimings | null;
}

export interface FileOpenTimings {
  bytes: number;
  pathResolutionMs: number;
  readAndVersionMs: number;
  decodeMs: number;
  newlineModelMs: number;
  totalMs: number;
}

function hasCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

function sameStat(left: BigIntStats, right: BigIntStats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

// The file watcher can lag a metadata-only update. Compare the exact bytes of
// the last accepted disk snapshot, never the pending editor buffer.
function sameFileBytes(
  disk: DiskSnapshot | null,
  baseline: Pick<DocumentRecord, 'bytes' | 'identity'>,
): boolean {
  return !!disk && disk.identity === baseline.identity && disk.bytes.equals(baseline.bytes);
}

function metadata(opened: OpenedDocument): DocumentMetadata {
  const { id, path: filePath, name, encoding, bom, defaultLineEnding, diskVersion } = opened;
  return { id, path: filePath, name, encoding, bom, defaultLineEnding, diskVersion };
}

function copyOpened(opened: OpenedDocument): OpenedDocument {
  return {
    ...opened,
    newlines: opened.newlines.map((entry) => ({ ...entry })),
    warnings: [...opened.warnings],
  };
}

/** Main-process only. The caller grants paths through native dialogs, never renderer paths. */
export class FileService {
  private readonly documents = new Map<string, DocumentRecord>();
  private readonly identities = new Map<string, string>();
  private readonly paths = new Map<string, string>();
  private operationQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly io: FileSystemOperations = nativeFileSystem,
    private readonly backups?: Pick<BackupStore, 'capture'>,
  ) {}

  newDocument(owner: number): OpenedDocument {
    this.assertOwner(owner);
    const opened: OpenedDocument = {
      id: randomUUID(),
      path: null,
      name: tr('未命名'),
      encoding: 'UTF-8',
      bom: false,
      defaultLineEnding: 'LF',
      diskVersion: null,
      text: '',
      newlines: [],
      warnings: [],
    };
    this.documents.set(opened.id, {
      ownershipEpoch: 0,
      owner,
      opened,
      bytes: Buffer.alloc(0),
      rawText: '',
      identity: null,
      savedRevision: -1,
      openTimings: null,
    });
    return copyOpened(opened);
  }

  async openFile(filePath: string, owner: number, encoding?: string): Promise<OpenedDocument> {
    this.assertOwner(owner);
    return this.enqueue(async () => {
      try {
        const start = performance.now();
        const canonicalPath = await this.io.realpath(filePath);
        const resolved = performance.now();
        const existingPathId = this.paths.get(canonicalPath);
        if (existingPathId) return copyOpened(this.owned(existingPathId, owner).opened);
        const snapshot = await this.readSnapshot(canonicalPath);
        const read = performance.now();
        const existingId = this.identities.get(snapshot.identity);
        if (existingId) return copyOpened(this.owned(existingId, owner).opened);
        const decoded = decodeFile(snapshot.bytes, encoding);
        const decodedAt = performance.now();
        const lines = parseLineEndings(decoded.text);
        const parsedAt = performance.now();
        const opened: OpenedDocument = {
          id: randomUUID(),
          path: canonicalPath,
          name: path.basename(canonicalPath),
          encoding: decoded.encoding,
          bom: decoded.bom,
          diskVersion: snapshot.version,
          warnings: decoded.warnings,
          ...lines,
        };
        this.documents.set(opened.id, {
          ownershipEpoch: 0,
          owner,
          opened,
          bytes: snapshot.bytes,
          rawText: decoded.text,
          identity: snapshot.identity,
          savedRevision: -1,
          openTimings: {
            bytes: snapshot.bytes.length,
            pathResolutionMs: resolved - start,
            readAndVersionMs: read - resolved,
            decodeMs: decodedAt - read,
            newlineModelMs: parsedAt - decodedAt,
            totalMs: parsedAt - start,
          },
        });
        this.identities.set(snapshot.identity, opened.id);
        this.paths.set(canonicalPath, opened.id);
        return copyOpened(opened);
      } catch (error) {
        if (error instanceof DocumentError) throw error;
        throw new DocumentError(
          'FILE_READ_FAILED',
          tr('无法读取文件，请检查路径、访问权限或文件占用状态。'),
        );
      }
    });
  }

  private async externalSnapshot(request: DiskRequest, owner: number) {
    const record = this.owned(request.id, owner);
    const file = record.opened.path;
    if (!file || record.opened.diskVersion !== request.baseline)
      throw new DocumentError('STALE_DISK', tr('文档已变更，请重新检查磁盘。'));
    let disk: DiskSnapshot | null;
    try {
      const pathNow = await this.io.realpath(file);
      if (pathNow !== file)
        throw new DocumentError('DISK_REDIRECT', tr('文件路径指向了其他位置，已停止自动重载。'));
      disk = await this.readOptionalSnapshot(file);
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
      disk = null;
    }
    this.owned(request.id, owner);
    if (disk) {
      const other = this.identities.get(disk.identity);
      if (other && other !== request.id)
        throw new DocumentError('DOCUMENT_ALREADY_OPEN', tr('磁盘文件已被其他标签打开。'));
    }
    return { record, disk };
  }

  checkDisk(request: DiskRequest, owner: number): Promise<DiskStatus> {
    return this.enqueue(async () => {
      const { record, disk } = await this.externalSnapshot(request, owner);
      if (!disk) return { kind: 'missing' } as const;
      if (disk.version === record.opened.diskVersion) return { kind: 'unchanged' } as const;
      return {
        kind: 'changed',
        version: disk.version,
        bytes: disk.bytes.length,
        sameContents: disk.bytes.equals(record.bytes),
      } as const;
    });
  }

  adoptDisk(request: AdoptDiskRequest, owner: number): Promise<OpenedDocument> {
    return this.enqueue(async () => {
      const { record, disk } = await this.externalSnapshot(request, owner);
      if (!disk || disk.version !== request.version)
        throw new DocumentError('STALE_DISK', tr('磁盘内容已再次改变，请重新检查。'));
      let decoded;
      try {
        decoded = decodeFile(disk.bytes, request.encoding ?? record.opened.encoding);
      } catch (error) {
        if (request.encoding || !(error instanceof DocumentError)) throw error;
        decoded = decodeFile(disk.bytes);
      }
      const opened: OpenedDocument = {
        ...metadata(record.opened),
        ...decoded,
        ...parseLineEndings(decoded.text),
        diskVersion: disk.version,
      };
      if (record.identity) this.identities.delete(record.identity);
      record.identity = disk.identity;
      this.identities.set(disk.identity, request.id);
      record.opened = opened;
      record.bytes = disk.bytes;
      record.rawText = decoded.text;
      return copyOpened(opened);
    });
  }

  changePath(
    source: EntryInfo,
    to: string | null,
    apply: () => Promise<void>,
    notify: (owner: number, doc: DocumentMetadata, removed: boolean) => void,
    complete: () => Promise<void>,
  ) {
    return this.enqueue(async () => {
      const affected = [...this.documents.values()].filter(
        (record) => record.opened.path && withinPath(source.file, record.opened.path),
      );
      if (
        to &&
        [...this.paths.keys()].some(
          (file) => withinPath(to, file) && !withinPath(source.file, file),
        )
      )
        throw new DocumentError('PATH_BUSY', tr('目标已有打开的文档。'));
      for (const record of affected) {
        if (record.transferring) throw new DocumentError('MOVING', tr('请等待移窗完成后再试。'));
        const file = record.opened.path!;
        if (
          (await this.io.realpath(file)) !== file ||
          (await this.readSnapshot(file)).version !== record.opened.diskVersion
        )
          throw new DocumentError('DISK_CONFLICT', tr('文件已在外部修改，请先核对文档。'));
      }
      await apply();
      for (const record of affected) {
        const file = record.opened.path!;
        if (this.documents.get(record.opened.id) !== record) continue;
        if (to) {
          const next = remap(file, source.file, to);
          let version = record.opened.diskVersion;
          try {
            const disk = await this.readSnapshot(next);
            if (disk.identity === record.identity && disk.bytes.equals(record.bytes))
              version = disk.version;
          } catch {
            /* Keep the old baseline so the watcher reports the conflict. */
          }
          if (this.documents.get(record.opened.id) !== record) continue;
          this.paths.delete(file);
          this.paths.set(next, record.opened.id);
          record.opened = {
            ...record.opened,
            path: next,
            name: path.basename(next),
            diskVersion: version,
          };
        }
        notify(record.owner, metadata(record.opened), !to);
      }
      await complete();
    });
  }

  reserveTransfer(key: import('../../shared/recovery').RevisionKey, owner: number) {
    return this.enqueue(async () => {
      const record = this.owned(key.id, owner);
      if (record.ownershipEpoch !== key.ownershipEpoch || record.savedRevision > key.revision)
        throw new DocumentError('STALE_TRANSFER', tr('文档状态已更新，请重试。'));
      record.transferring = true;
      const document = copyOpened(record.opened);
      return {
        document,
        cancel: () => {
          if (record.owner === owner && record.ownershipEpoch === key.ownershipEpoch)
            record.transferring = false;
        },
        commit: (target: number) => {
          this.assertOwner(target);
          if (
            target === owner ||
            this.documents.get(key.id) !== record ||
            record.owner !== owner ||
            !record.transferring ||
            record.ownershipEpoch !== key.ownershipEpoch
          )
            throw new DocumentError('STALE_TRANSFER', tr('移窗请求已失效。'));
          record.owner = target;
          record.transferring = false;
          return ++record.ownershipEpoch;
        },
      };
    });
  }

  grant(id: string, owner: number) {
    const record = this.owned(id, owner);
    return {
      metadata: metadata(record.opened),
      ownershipEpoch: record.ownershipEpoch,
      savedRevision: record.savedRevision,
    };
  }

  private async recoveryDisk(meta: DocumentMetadata) {
    if (!meta.path) return null;
    try {
      if ((await this.io.realpath(meta.path)) !== meta.path) return null;
      return await this.readOptionalSnapshot(meta.path);
    } catch (error) {
      if (hasCode(error, 'ENOENT') || hasCode(error, 'ENOTDIR')) return null;
      throw error;
    }
  }

  async previewRecovery(
    meta: DocumentMetadata,
    text: string,
  ): Promise<import('../../shared/recovery').RecoveryPreview> {
    const disk = await this.recoveryDisk(meta);
    return {
      text,
      disk: !meta.path
        ? 'untitled'
        : !disk
          ? 'missing'
          : disk.version === meta.diskVersion
            ? 'original'
            : 'changed',
      ...(disk && disk.version !== meta.diskVersion
        ? { diskText: decodeFile(disk.bytes, meta.encoding).text }
        : {}),
    };
  }

  restoreRecovery(meta: DocumentMetadata, owner: number, epoch: number): Promise<OpenedDocument> {
    this.assertOwner(owner);
    return this.enqueue(async () => {
      const disk = await this.recoveryDisk(meta);
      const file = disk ? meta.path : null;
      if (
        this.documents.has(meta.id) ||
        (file && this.paths.has(file)) ||
        (disk && this.identities.has(disk.identity))
      )
        throw new DocumentError('ALREADY_OPEN', tr('该文档已打开，请先关闭对应标签或稍后恢复。'));
      const decoded = disk ? decodeFile(disk.bytes, meta.encoding) : { text: '', warnings: [] };
      const opened: OpenedDocument = {
        ...meta,
        path: file,
        name: file ? path.basename(file) : tr('未命名'),
        diskVersion: disk?.version ?? null,
        ...parseLineEndings(decoded.text),
        warnings:
          meta.path && !file
            ? [tr('原文件已移动或不可用，已作为未命名文档恢复。原路径 ') + meta.path]
            : disk && disk.version !== meta.diskVersion
              ? [tr('磁盘内容有变化。已恢复草稿，请核对后手动保存。')]
              : decoded.warnings,
      };
      this.documents.set(meta.id, {
        owner,
        ownershipEpoch: epoch,
        opened,
        bytes: disk?.bytes ?? Buffer.alloc(0),
        rawText: decoded.text,
        identity: disk?.identity ?? null,
        savedRevision: -1,
        openTimings: null,
      });
      if (file && disk) {
        this.paths.set(file, meta.id);
        this.identities.set(disk.identity, meta.id);
      }
      return copyOpened(opened);
    });
  }

  isOpenPath(file: string): boolean {
    return this.paths.has(file);
  }
  getMetadata(id: string, owner: number): DocumentMetadata {
    return metadata(this.owned(id, owner).opened);
  }

  replaceClosed(
    file: string,
    authorize: () => Promise<void>,
    transform: (text: string) => string,
    expected?: string,
  ) {
    return this.enqueue(async () => {
      const conflict = (): never => {
        throw new DocumentError(
          'DISK_CONFLICT',
          tr('文件已改变或正在其他标签中打开，请重新搜索。'),
        );
      };
      const read = async () => {
        await authorize();
        if (this.paths.has(file) || (await this.io.stat(file)).size > 16777216n) conflict();
        const disk = await this.readSnapshot(file);
        if (
          this.identities.has(disk.identity) ||
          disk.stats.nlink !== 1n ||
          (expected !== undefined && disk.version !== expected)
        )
          conflict();
        return disk;
      };
      const prior = await read();
      const decoded = decodeFile(prior.bytes);
      const encode = (text: string) => encodeFile(text, decoded.encoding, decoded.bom);
      if (
        decoded.warnings.length ||
        decoded.text.includes('\0') ||
        !encode(decoded.text).equals(prior.bytes)
      )
        throw new DocumentError('UNSAFE_ENCODING', tr('无法无损替换，请先在编辑器中打开文件。'));
      const bytes = encode(transform(decoded.text));
      if (expected !== undefined && !bytes.equals(prior.bytes)) {
        const store = this.backups;
        if (!store) throw new DocumentError('BACKUP_REQUIRED', tr('没有可用的备份目录。'));
        let captured = false;
        await this.atomicWrite(file, bytes, Number(prior.stats.mode & 0o777n), async () => {
          await authorize();
          if (!captured) {
            await store.capture(file, prior.bytes, decoded.encoding);
            captured = true;
          }
          await read();
          await authorize();
        });
      }
      return prior.version;
    });
  }

  getOpenTimings(id: string, owner: number): FileOpenTimings | null {
    const value = this.owned(id, owner).openTimings;
    return value ? { ...value } : null;
  }

  releaseDocument(id: string, owner: number): void {
    const record = this.owned(id, owner);
    if (record.identity) this.identities.delete(record.identity);
    if (record.opened.path) this.paths.delete(record.opened.path);
    this.documents.delete(id);
  }

  releaseOwner(owner: number): void {
    for (const [id, record] of this.documents) {
      if (record.owner === owner) {
        record.transferring = false;
        this.releaseDocument(id, owner);
      }
    }
  }

  async saveDocument(
    request: SaveRequest,
    owner: number,
    targetPath?: string,
  ): Promise<SavedDocument> {
    this.owned(request.id, owner);
    if (!Number.isSafeInteger(request.revision) || request.revision < 0) {
      throw new DocumentError('INVALID_REVISION', tr('保存版本无效。'));
    }
    // Copy now: callers may keep typing or mutate their request while a preceding save is pending.
    const snapshot: SaveRequest = {
      ...request,
      newlines: request.newlines.map((entry) => ({ ...entry })),
    };
    return this.enqueue(() => this.performSave(snapshot, owner, targetPath));
  }

  private async performSave(
    request: SaveRequest,
    owner: number,
    targetPath?: string,
  ): Promise<SavedDocument> {
    const verifyOwner = () => {
      const current = this.owned(request.id, owner);
      if ((request.ownershipEpoch ?? 0) !== current.ownershipEpoch)
        throw new DocumentError('STALE_OWNER', tr('文档已移窗，请在新窗口保存。'));
      return current;
    };
    const record = verifyOwner();
    if (request.revision < record.savedRevision) {
      throw new DocumentError('STALE_REVISION', tr('此保存请求已过期，较新的版本已经保存。'));
    }
    const selectedPath = targetPath ?? record.opened.path;
    if (!selectedPath || ((request.saveAs || request.copyOnly) && !targetPath)) {
      throw new DocumentError('SAVE_PATH_REQUIRED', tr('请先选择保存位置。'));
    }
    const encoding = canonicalEncoding(request.encoding);
    const rawText = serializeLineEndings(request.text, request.newlines, request.defaultLineEnding);
    // Preserve exact bytes when content and encoding options have not changed.
    const bytes =
      rawText === record.rawText &&
      encoding === record.opened.encoding &&
      request.bom === record.opened.bom
        ? record.bytes
        : encodeFile(rawText, encoding, request.bom);
    let committed = false;
    try {
      const canonicalPath = await this.canonicalTarget(selectedPath);
      if (!targetPath && canonicalPath !== record.opened.path) {
        throw new DocumentError(
          'DISK_CONFLICT',
          tr('原路径指向了其他位置，已停止覆盖。请另存为或重新打开。'),
        );
      }
      const priorDisk = await this.readOptionalSnapshot(canonicalPath);
      const registeredId =
        this.paths.get(canonicalPath) ??
        (priorDisk ? this.identities.get(priorDisk.identity) : undefined);
      if (
        request.copyOnly &&
        (registeredId === request.id || record.opened.path === canonicalPath)
      ) {
        throw new DocumentError('COPY_IS_SOURCE', tr('副本不能覆盖当前文件，请选择其他位置。'));
      }
      if (registeredId && registeredId !== request.id) {
        throw new DocumentError(
          'DOCUMENT_ALREADY_OPEN',
          tr('此文件已在其他标签中打开，请先关闭该标签。'),
        );
      }
      const sameTarget = record.opened.path === canonicalPath;
      if (
        sameTarget &&
        priorDisk?.version !== record.opened.diskVersion &&
        !sameFileBytes(priorDisk, record)
      ) {
        throw new DocumentError(
          'DISK_CONFLICT',
          tr('磁盘文件已被外部修改或删除，请重新载入或另存为。'),
        );
      }
      const expectedVersion = priorDisk?.version ?? null;
      if (!sameTarget || !priorDisk || !priorDisk.bytes.equals(bytes)) {
        const permissions = priorDisk ? Number(priorDisk.stats.mode & 0o777n) : undefined;
        let backedUp = false;
        await this.atomicWrite(canonicalPath, bytes, permissions, async () => {
          verifyOwner();
          if (priorDisk && this.backups && !backedUp) {
            await this.backups.capture(
              canonicalPath,
              priorDisk.bytes,
              sameTarget ? record.opened.encoding : null,
            );
            backedUp = true;
          }
          const current = await this.readOptionalSnapshot(canonicalPath);
          if (
            (current?.version ?? null) !== expectedVersion &&
            !(
              sameTarget &&
              priorDisk &&
              current &&
              current.stats.mode === priorDisk.stats.mode &&
              sameFileBytes(current, priorDisk)
            )
          ) {
            throw new DocumentError(
              'DISK_CONFLICT',
              tr('保存期间磁盘文件发生变化，已保留外部版本。'),
            );
          }
          verifyOwner();
        });
        committed = true;
      }
      const saved = await this.readSnapshot(canonicalPath);
      // A subsequent external write must never be accepted as our saved baseline.
      if (!saved.bytes.equals(bytes)) {
        throw new DocumentError('DISK_CONFLICT', tr('保存完成时检测到外部修改，请核对磁盘文件。'));
      }
      verifyOwner();
      if (request.copyOnly) {
        // The returned metadata describes the copy for Recent Files. The source
        // keeps its identity, encoding, disk version and saved revision.
        return {
          id: request.id,
          ownershipEpoch: record.ownershipEpoch,
          path: canonicalPath,
          name: path.basename(canonicalPath),
          encoding,
          bom: request.bom,
          defaultLineEnding: request.defaultLineEnding,
          diskVersion: saved.version,
          revision: request.revision,
          cancelled: false,
        };
      }
      if (record.identity) this.identities.delete(record.identity);
      if (record.opened.path) this.paths.delete(record.opened.path);
      record.opened = {
        ...metadata(record.opened),
        path: canonicalPath,
        name: path.basename(canonicalPath),
        encoding,
        bom: request.bom,
        defaultLineEnding: request.defaultLineEnding,
        diskVersion: saved.version,
        text: request.text,
        newlines: request.newlines.map((entry) => ({ ...entry })),
        warnings: [],
      };
      record.bytes = Buffer.from(bytes);
      record.rawText = rawText;
      record.savedRevision = request.revision;
      record.identity = saved.identity;
      this.identities.set(saved.identity, request.id);
      this.paths.set(canonicalPath, request.id);
      return {
        ...metadata(record.opened),
        ownershipEpoch: record.ownershipEpoch,
        revision: request.revision,
        cancelled: false,
      };
    } catch (error) {
      if (error instanceof DocumentError) throw error;
      if (committed) {
        throw new DocumentError(
          'SAVE_VERIFICATION_FAILED',
          tr('文件已写入，但无法核对保存结果。请保留当前内容并检查磁盘文件。'),
        );
      }
      throw new DocumentError(
        'FILE_WRITE_FAILED',
        tr('无法保存文件，原文件将保留。请检查可用空间、访问权限或文件占用状态后重试。'),
      );
    }
  }

  private async canonicalTarget(filePath: string): Promise<string> {
    try {
      return await this.io.realpath(filePath);
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
      const absolute = path.resolve(filePath);
      const directory = await this.io.realpath(path.dirname(absolute));
      return path.join(directory, path.basename(absolute));
    }
  }

  private async readOptionalSnapshot(filePath: string): Promise<DiskSnapshot | null> {
    try {
      return await this.readSnapshot(filePath);
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return null;
      throw error;
    }
  }

  private async readSnapshot(filePath: string): Promise<DiskSnapshot> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const before = await this.io.stat(filePath);
      if (!before.isFile()) throw new DocumentError('NOT_A_FILE', tr('请选择普通文本文件。'));
      const bytes = await this.io.readFile(filePath);
      const after = await this.io.stat(filePath);
      if (!sameStat(before, after) || after.size !== BigInt(bytes.length)) continue;
      const digest = createHash('sha256').update(bytes).digest('hex');
      return {
        bytes,
        stats: after,
        version: `${after.dev}:${after.ino}:${after.mtimeNs}:${after.ctimeNs}:${digest}`,
        identity: `${after.dev}:${after.ino}`,
      };
    }
    throw new DocumentError('DISK_CONFLICT', tr('文件正在被其他程序修改，请稍后重试。'));
  }

  private async atomicWrite(
    filePath: string,
    bytes: Buffer,
    mode: number | undefined,
    beforeCommit: () => Promise<void>,
  ): Promise<void> {
    const temporary = path.join(
      path.dirname(filePath),
      `.${path.basename(filePath)}.${randomUUID()}.tmp`,
    );
    let handle: FileHandle | undefined;
    let created = false;
    try {
      handle = await this.io.open(temporary, 'wx', mode === undefined ? 0o600 : mode & 0o777);
      created = true;
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = undefined;
      for (let attempt = 0; ; attempt++) {
        // Waiting for a transient Windows sharing failure must never overwrite
        // a target changed by another application or outlive this capability.
        await beforeCommit();
        try {
          await this.io.rename(temporary, filePath);
          break;
        } catch (error) {
          if (
            process.platform !== 'win32' ||
            attempt >= 3 ||
            !['EPERM', 'EBUSY', 'EACCES'].some((code) => hasCode(error, code))
          )
            throw error;
          await new Promise((done) => setTimeout(done, 20 * 2 ** attempt));
        }
      }
      created = false;
    } finally {
      if (handle) await handle.close().catch(() => undefined);
      if (created) await this.io.unlink(temporary).catch(() => undefined);
    }
  }

  private assertOwner(owner: number): void {
    if (!Number.isSafeInteger(owner) || owner < 0) {
      throw new DocumentError('DOCUMENT_OWNERSHIP', tr('文档窗口身份无效。'));
    }
  }

  private owned(id: string, owner: number): DocumentRecord {
    const record = this.documents.get(id);
    if (!record || record.owner !== owner) {
      throw new DocumentError('DOCUMENT_OWNERSHIP', tr('此窗口没有访问该文档的权限。'));
    }
    if (record.transferring) throw new DocumentError('MOVING', tr('此文档正在移到新窗口。'));
    return record;
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(operation, operation);
    this.operationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
