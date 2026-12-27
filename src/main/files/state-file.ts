import { tr } from '../../shared/i18n';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { DocumentError } from '../../shared/contracts';
import { writeStateFile } from './atomic-state';

type StateNamespace = 'recentFiles' | 'windows' | 'files';
type StateData = { schema: 1 } & Record<string, unknown>;
interface LegacyRecentFile {
  path: string;
  decode(value: unknown): unknown;
}

class InvalidStateFile extends DocumentError {
  constructor(readonly file: string) {
    super('STATE_INVALID', tr('应用状态文件已损坏或版本不受支持，请备份并重置后重试。'));
  }
}

function missing(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT';
}

/** One main-process queue owns the complete state.json; consumers validate their own namespace. */
export class AppStateFile {
  private loaded: Promise<StateData> | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly file: string,
    private readonly persist: (file: string, contents: string) => Promise<void> = writeStateFile,
    private readonly legacyRecent?: LegacyRecentFile,
  ) {}

  private async parse(file: string): Promise<unknown> {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new InvalidStateFile(file);
    const bytes = await fs.readFile(file);
    if (bytes.length > 16 * 1024 * 1024) throw new InvalidStateFile(file);
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown;
    } catch {
      throw new InvalidStateFile(file);
    }
  }

  private load(): Promise<StateData> {
    if (this.loaded) return this.loaded;
    const pending: Promise<StateData> = (async () => {
      let value: unknown;
      try {
        value = await this.parse(this.file);
      } catch (error) {
        if (!missing(error)) throw error;
        const legacy = this.legacyRecent;
        if (!legacy) return { schema: 1 };
        let old: unknown;
        try {
          old = await this.parse(legacy.path);
        } catch (legacyError) {
          if (missing(legacyError)) return { schema: 1 };
          throw legacyError;
        }
        let recentFiles: unknown;
        try {
          recentFiles = legacy.decode(old);
        } catch {
          throw new InvalidStateFile(legacy.path);
        }
        const migrated: StateData = structuredClone({ schema: 1, recentFiles });
        await this.persist(this.file, JSON.stringify(migrated));
        return migrated;
      }
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        !('schema' in value) ||
        value.schema !== 1
      )
        throw new InvalidStateFile(this.file);
      return value as StateData;
    })();
    this.loaded = pending;
    void pending.catch(() => {
      if (this.loaded === pending) this.loaded = undefined;
    });
    return pending;
  }

  async read<T>(namespace: StateNamespace, decode: (value: unknown) => T): Promise<T> {
    await this.queue;
    const state = await this.load();
    return decode(structuredClone(state[namespace]));
  }

  update(
    namespace: StateNamespace,
    change: (value: unknown) => unknown,
    options: { resetInvalidRoot?: boolean } = {},
  ): Promise<void> {
    const operation = this.queue.then(async () => {
      let current: StateData;
      try {
        current = await this.load();
      } catch (error) {
        if (!options.resetInvalidRoot || !(error instanceof InvalidStateFile)) throw error;
        // Preserve exact original bytes before replacing an unreadable root, including legacy input.
        const backup = `${error.file}.corrupt-${randomUUID()}`;
        await fs.copyFile(error.file, backup, constants.COPYFILE_EXCL);
        const handle = await fs.open(backup, 'r+');
        try {
          await handle.sync();
        } finally {
          await handle.close();
        }
        current = { schema: 1 };
      }
      const next: StateData = structuredClone({
        ...current,
        [namespace]: change(structuredClone(current[namespace])),
      });
      const contents = JSON.stringify(next);
      if (Buffer.byteLength(contents, 'utf8') > 16 * 1024 * 1024)
        throw new DocumentError('STATE_TOO_LARGE', tr('应用状态超过大小限制，未写入更改。'));
      await this.persist(this.file, contents);
      this.loaded = Promise.resolve(structuredClone(next));
    });
    this.queue = operation.catch(() => undefined);
    return operation;
  }
}
