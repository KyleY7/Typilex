import { tr } from '../../shared/i18n';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { DocumentError, type DocumentMetadata } from '../../shared/contracts';
import { isLineEnding } from '../../shared/eol';
import type {
  EditorSnapshot,
  RecoveryChoice,
  RecoveryItem,
  RecoveryList,
  RevisionKey,
} from '../../shared/recovery';
import { writeStateFile } from './atomic-state';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const integer = (value: number) => Number.isSafeInteger(value) && value >= 0;

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new DocumentError('INVALID_RECOVERY', tr('恢复记录无效或已过期。'));
}

export function validateKey(key: RevisionKey) {
  requireValid(
    key &&
      typeof key.id === 'string' &&
      uuid.test(key.id) &&
      integer(key.revision) &&
      integer(key.ownershipEpoch),
  );
}

export function validateSnapshot(snapshot: EditorSnapshot) {
  validateKey(snapshot);
  requireValid(
    snapshot.defaultLineEnding === undefined || isLineEnding(snapshot.defaultLineEnding),
  );
  if (snapshot.historyEndings) {
    for (const side of ['undo', 'redo'] as const) {
      const branch = snapshot.historyEndings[side];
      requireValid(branch && typeof branch === 'object' && !Array.isArray(branch));
      for (const entries of Object.values(branch))
        requireValid(
          Array.isArray(entries) &&
            entries.every((e) => e && integer(e.offset) && isLineEnding(e.ending)),
        );
      const defaults = snapshot.historyEndings.defaults?.[side];
      if (defaults !== undefined)
        requireValid(
          defaults &&
            typeof defaults === 'object' &&
            !Array.isArray(defaults) &&
            Object.values(defaults).every(isLineEnding),
        );
    }
  }
  const { text, newlines, selection, history, options, scroll } = snapshot;
  requireValid(typeof text === 'string' && !text.includes('\r') && Array.isArray(newlines));
  let position = -1;
  for (const entry of newlines) {
    position = text.indexOf('\n', position + 1);
    requireValid(position >= 0 && entry && entry.offset === position && isLineEnding(entry.ending));
  }
  requireValid(text.indexOf('\n', position + 1) === -1);
  const validPosition = (n: number) => integer(n) && n <= text.length;
  requireValid(
    selection &&
      integer(selection.main) &&
      Array.isArray(selection.ranges) &&
      selection.main < selection.ranges.length &&
      selection.ranges.every((r) => r && validPosition(r.anchor) && validPosition(r.head)),
  );
  requireValid(history && Array.isArray(history.done) && Array.isArray(history.undone));
  requireValid(
    scroll &&
      validPosition(scroll.anchor) &&
      Number.isFinite(scroll.offset) &&
      Number.isFinite(scroll.left),
  );
  requireValid(
    options &&
      typeof options.sourceMode === 'boolean' &&
      typeof options.numbering === 'boolean' &&
      (options.engine === 'mathjax' || options.engine === 'katex'),
  );
  for (const key of ['syntax', 'formatting'] as const) {
    const group = options[key];
    requireValid(
      group &&
        typeof group === 'object' &&
        !Array.isArray(group) &&
        Object.values(group).every((value) => typeof value === 'boolean'),
    );
  }
  const { generation, input } = options;
  requireValid(
    generation &&
      ['atx', 'setext'].includes(generation.headingStyle) &&
      ['-', '*'].includes(generation.bulletMarker) &&
      ['increment', 'one'].includes(generation.orderedStyle),
  );
  requireValid(
    input &&
      ['off', 'input', 'render'].includes(input.smartPunctuation) &&
      [input.bracketPairs, input.emojiAutomatic, input.listAssist, input.markdownPairs].every(
        (value) => typeof value === 'boolean',
      ),
  );
}

interface RecoveryRecord {
  schemaVersion: 1;
  sessionId: string;
  updatedAt: number;
  metadata: DocumentMetadata;
  snapshot: EditorSnapshot;
}

interface RecoveryAuthority {
  metadata: DocumentMetadata;
  ownershipEpoch: number;
  savedRevision: number;
}
type Authority = (id: string, owner: number) => RecoveryAuthority;
const digest = (record: RecoveryRecord) =>
  createHash('sha256').update(JSON.stringify(record)).digest('hex');
const missing = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

function itemOf(record: RecoveryRecord, hash: string): RecoveryItem {
  const { id, ownershipEpoch, revision } = record.snapshot;
  return {
    id,
    ownershipEpoch,
    revision,
    name: record.metadata.name,
    path: record.metadata.path,
    digest: hash,
    updatedAt: record.updatedAt,
  };
}

export class RecoveryStore {
  private readonly sessionId = randomUUID();
  private readonly directory: string;
  private readonly pending = new Map<string, RecoveryItem>();
  private readonly watermarks = new Map<
    string,
    { ownershipEpoch: number; revision: number; cleared: boolean }
  >();
  private queue: Promise<unknown> = Promise.resolve();
  private damaged = 0;

  constructor(
    profile: string,
    private readonly authority: Authority,
    private readonly write: typeof writeStateFile = writeStateFile,
  ) {
    this.directory = path.join(profile, 'recovery');
  }

  private serial<T>(operation: () => Promise<T>) {
    const running = this.queue.then(operation, operation);
    this.queue = running.then(
      () => undefined,
      () => undefined,
    );
    return running;
  }

  private file(id: string) {
    requireValid(typeof id === 'string' && uuid.test(id));
    return path.join(this.directory, id + '.json');
  }

  private async verifyDirectory() {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(this.directory);
    requireValid(stat.isDirectory() && !stat.isSymbolicLink());
  }

  private async read(id: string) {
    const file = this.file(id);
    const stat = await fs.lstat(file);
    requireValid(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1);
    const { record, sha256 } = JSON.parse(await fs.readFile(file, 'utf8')) as {
      record: RecoveryRecord;
      sha256: string;
    };
    requireValid(
      record &&
        record.schemaVersion === 1 &&
        uuid.test(record.sessionId) &&
        integer(record.updatedAt) &&
        sha256 === digest(record),
    );
    validateSnapshot(record.snapshot);
    const meta = record.metadata;
    requireValid(
      meta &&
        meta.id === id &&
        record.snapshot.id === id &&
        typeof meta.name === 'string' &&
        typeof meta.bom === 'boolean' &&
        typeof meta.encoding === 'string' &&
        isLineEnding(meta.defaultLineEnding),
    );
    requireValid(
      (meta.path === null && meta.diskVersion === null) ||
        (typeof meta.path === 'string' &&
          path.isAbsolute(meta.path) &&
          !meta.path.includes('\0') &&
          typeof meta.diskVersion === 'string'),
    );
    return { record, item: itemOf(record, sha256) };
  }

  initialize() {
    return this.serial(async () => {
      await this.verifyDirectory();
      for (const name of await fs.readdir(this.directory)) {
        if (/^\.state-.*\.tmp$/.test(name)) {
          this.damaged++;
          continue;
        }
        if (!name.endsWith('.json') || !uuid.test(name.slice(0, -5))) continue;
        try {
          const { item } = await this.read(name.slice(0, -5));
          this.pending.set(item.id, item);
        } catch {
          this.damaged++;
        }
      }
      await this.write(
        path.join(this.directory, 'session.json'),
        JSON.stringify({ sessionId: this.sessionId }),
      );
    });
  }

  list(): RecoveryList {
    return {
      items: [...this.pending.values()].sort((a, b) => b.updatedAt - a.updatedAt),
      damaged: this.damaged,
    };
  }

  private async selected(choice: RecoveryChoice) {
    requireValid(choice && !this.claiming.has(choice.id));
    requireValid(
      choice &&
        this.pending.has(choice.id) &&
        this.pending.get(choice.id)?.digest === choice.digest,
    );
    await this.verifyDirectory();
    const { record, item } = await this.read(choice.id);
    requireValid(item.digest === choice.digest);
    return record;
  }

  inspect(choice: RecoveryChoice) {
    return this.serial(() => this.selected(choice));
  }

  discard(choice: RecoveryChoice) {
    return this.serial(async () => {
      await this.selected(choice);
      await fs.unlink(this.file(choice.id));
      this.pending.delete(choice.id);
    });
  }

  private claiming = new Set<string>();
  async claim<T>(choice: RecoveryChoice, restore: (record: RecoveryRecord) => Promise<T>) {
    const record = await this.serial(async () => {
      const record = await this.selected(choice);
      this.claiming.add(choice.id);
      return record;
    });
    // Restoring may wait on the file queue, which can itself be updating paths in recovery.
    try {
      const result = await restore(record);
      this.pending.delete(choice.id);
      return result;
    } finally {
      this.claiming.delete(choice.id);
    }
  }

  private check(key: RevisionKey, owner: number) {
    validateKey(key);
    const grant = this.authority(key.id, owner);
    requireValid(
      grant.ownershipEpoch === key.ownershipEpoch &&
        grant.metadata.id === key.id &&
        !this.pending.has(key.id),
    );
    return grant;
  }

  persist(snapshot: EditorSnapshot, owner: number) {
    return this.serial(async () => {
      const { id, ownershipEpoch, revision } = snapshot;
      const { metadata, savedRevision } = this.check(snapshot, owner);
      const mark = this.watermarks.get(id);
      requireValid(
        revision > savedRevision &&
          (!mark ||
            ownershipEpoch > mark.ownershipEpoch ||
            (ownershipEpoch === mark.ownershipEpoch &&
              (revision > mark.revision || (revision === mark.revision && !mark.cleared)))),
      );
      validateSnapshot(snapshot);
      await this.verifyDirectory();
      const record: RecoveryRecord = {
        schemaVersion: 1,
        sessionId: this.sessionId,
        updatedAt: Date.now(),
        metadata,
        snapshot,
      };
      const sha256 = digest(record);
      await this.write(this.file(id), JSON.stringify({ record, sha256 }));
      this.watermarks.set(id, { ownershipEpoch, revision, cleared: false });
      this.check(snapshot, owner);
      return itemOf(record, sha256);
    });
  }

  clear(key: RevisionKey, owner: number) {
    return this.serial(async () => {
      this.check(key, owner);
      const { id, revision, ownershipEpoch } = key;
      const mark = this.watermarks.get(id);
      if (mark && (mark.ownershipEpoch > ownershipEpoch || mark.revision > revision)) return false;
      await this.verifyDirectory();
      try {
        const previous = await this.read(id);
        if (previous.item.ownershipEpoch > ownershipEpoch || previous.item.revision > revision)
          return false;
        this.check(key, owner);
        await fs.unlink(this.file(id));
      } catch (error) {
        if (!missing(error)) throw error;
      }
      this.watermarks.set(id, { ownershipEpoch, revision, cleared: true });
      return true;
    });
  }

  relocate(from: string, to: string) {
    return this.serial(async () => {
      await this.verifyDirectory();
      for (const name of await fs.readdir(this.directory)) {
        if (!name.endsWith('.json') || !uuid.test(name.slice(0, -5))) continue;
        const id = name.slice(0, -5);
        const previous = await this.read(id).catch(() => null);
        const file = previous?.record.metadata.path;
        if (!previous || !file || !(file === from || file.startsWith(from + path.sep))) continue;
        const target = path.join(to, path.relative(from, file));
        const record = previous.record;
        record.metadata = { ...record.metadata, path: target, name: path.basename(target) };
        const sha256 = digest(record);
        await this.write(this.file(id), JSON.stringify({ record, sha256 }));
        if (this.pending.has(id)) this.pending.set(id, itemOf(record, sha256));
      }
    });
  }

  finish() {
    return this.serial(async () => {
      await this.verifyDirectory();
      const marker = path.join(this.directory, 'session.json');
      const session = JSON.parse(await fs.readFile(marker, 'utf8')) as { sessionId: string };
      requireValid(session.sessionId === this.sessionId);
      await fs.unlink(marker);
    });
  }
}
