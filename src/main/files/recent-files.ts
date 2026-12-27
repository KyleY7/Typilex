import { tr } from '../../shared/i18n';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { DocumentError } from '../../shared/contracts';
import { recentFileLimit, type RecentFile } from '../../shared/recent-files';
import { canonicalEncoding } from './encoding';
import { AppStateFile } from './state-file';
import { writeStateFile } from './atomic-state';

export { writeStateFile as writeRecentFile } from './atomic-state';

export function decodeLegacyRecentFiles(value: unknown): RecentFile[] {
  const invalid = () =>
    new DocumentError('RECENT_INVALID', tr('最近文件目录已损坏，请清空列表后重试。'));
  if (
    !value ||
    typeof value !== 'object' ||
    !('schema' in value) ||
    value.schema !== 1 ||
    !('entries' in value) ||
    !Array.isArray(value.entries) ||
    value.entries.length > recentFileLimit
  )
    throw invalid();
  const ids = new Set<string>(),
    paths = new Set<string>();
  return value.entries.map((entry: unknown) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      !('id' in entry) ||
      typeof entry.id !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(entry.id) ||
      ids.has(entry.id) ||
      !('path' in entry) ||
      typeof entry.path !== 'string' ||
      entry.path.length > 32768 ||
      entry.path.includes('\0') ||
      !path.isAbsolute(entry.path) ||
      paths.has(entry.path) ||
      !('lastOpened' in entry) ||
      typeof entry.lastOpened !== 'number' ||
      !Number.isSafeInteger(entry.lastOpened) ||
      entry.lastOpened < 0
    )
      throw invalid();
    ids.add(entry.id);
    paths.add(entry.path);
    let encoding: string | undefined;
    if ('encoding' in entry) {
      if (typeof entry.encoding !== 'string' || entry.encoding.length > 64) throw invalid();
      try {
        encoding = canonicalEncoding(entry.encoding);
      } catch {
        throw invalid();
      }
    }
    return {
      id: entry.id,
      path: entry.path,
      name: path.basename(entry.path),
      lastOpened: entry.lastOpened,
      ...(encoding ? { encoding } : {}),
    };
  });
}

function decodeRecentFiles(value: unknown): RecentFile[] {
  return decodeLegacyRecentFiles({ schema: 1, entries: value === undefined ? [] : value });
}

/** Main-only capability catalog. Call remember only with a successfully granted canonical path. */
export class RecentFiles {
  relocate(from: string, to?: string) {
    return this.state.update('recentFiles', (value) => {
      const entries = decodeRecentFiles(value);
      const paths = new Set<string>();
      return entries.flatMap((entry) => {
        let file = entry.path;
        if (file === from || file.startsWith(from + path.sep)) {
          if (!to) return [];
          file = path.join(to, path.relative(from, file));
        }
        if (paths.has(file)) return [];
        paths.add(file);
        return [{ ...entry, path: file, name: path.basename(file) }];
      });
    });
  }
  private readonly state: AppStateFile;

  constructor(
    file: string | AppStateFile,
    persist: (file: string, contents: string) => Promise<void> = writeStateFile,
  ) {
    this.state = typeof file === 'string' ? new AppStateFile(file, persist) : file;
  }

  list(): Promise<RecentFile[]> {
    return this.state.read('recentFiles', decodeRecentFiles);
  }

  async resolve(id: string): Promise<string> {
    return (await this.get(id)).path;
  }

  async get(id: string): Promise<RecentFile> {
    const entries = await this.list();
    const entry = entries.find((entry) => entry.id === id);
    if (!entry)
      throw new DocumentError('RECENT_NOT_FOUND', tr('此最近文件已移除，请重新选择文件。'));
    return entry;
  }

  remember(canonicalPath: string, now = Date.now(), encoding?: string): Promise<void> {
    if (
      !path.isAbsolute(canonicalPath) ||
      canonicalPath.includes('\0') ||
      canonicalPath.length > 32768 ||
      !Number.isSafeInteger(now) ||
      now < 0
    )
      return Promise.reject(
        new DocumentError('RECENT_INVALID_PATH', tr('最近文件路径或时间无效。')),
      );
    let rememberedEncoding: string | undefined;
    try {
      rememberedEncoding = encoding === undefined ? undefined : canonicalEncoding(encoding);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.state.update('recentFiles', (value) => {
      const entries = decodeRecentFiles(value);
      return [
        {
          id: entries.find((entry) => entry.path === canonicalPath)?.id ?? randomUUID(),
          path: canonicalPath,
          name: path.basename(canonicalPath),
          lastOpened: now,
          ...(rememberedEncoding ? { encoding: rememberedEncoding } : {}),
        },
        ...entries.filter((entry) => entry.path !== canonicalPath),
      ].slice(0, recentFileLimit);
    });
  }

  clear(allowStateReset = false): Promise<void> {
    return this.state.update('recentFiles', () => [], { resetInvalidRoot: allowStateReset });
  }
}
