import { tr } from '../../shared/i18n';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { promisify } from 'node:util';
import { DocumentError } from '../../shared/contracts';

export const directoryEntryLimit = 100000;
export interface DirectoryEntry {
  name: string;
  kind: 'file' | 'directory' | 'other';
  hidden: boolean;
  link: boolean;
}
export interface DirectoryRead {
  entries: DirectoryEntry[];
  truncated: boolean;
}
export type DirectoryReader = (directory: string) => Promise<DirectoryRead>;
const execute = promisify(execFile);

/** The executable is selected from application resources, never from an IPC request. */
export function createDirectoryReader(windowsExecutable: string): DirectoryReader {
  return async (directory) => {
    try {
      if (process.platform === 'win32') {
        const { stdout } = await execute(windowsExecutable, [directory], {
          windowsHide: true,
          encoding: 'utf8',
          timeout: 10000,
          maxBuffer: 32 * 1024 * 1024,
        });
        const value: unknown = JSON.parse(stdout);
        if (
          !value ||
          typeof value !== 'object' ||
          !('entries' in value) ||
          !Array.isArray(value.entries) ||
          value.entries.length > directoryEntryLimit ||
          !('truncated' in value) ||
          typeof value.truncated !== 'boolean'
        )
          throw Error('Invalid directory response');
        return {
          entries: value.entries.map((entry: unknown) => {
            if (
              !entry ||
              typeof entry !== 'object' ||
              !('name' in entry) ||
              typeof entry.name !== 'string' ||
              !entry.name ||
              entry.name === '.' ||
              entry.name === '..' ||
              /[\\/\0]/.test(entry.name) ||
              !('attributes' in entry) ||
              !Number.isSafeInteger(entry.attributes) ||
              (entry.attributes as number) < 0
            )
              throw Error('Invalid directory entry');
            const attributes = entry.attributes as number;
            return {
              name: entry.name,
              kind: attributes & 16 ? ('directory' as const) : ('file' as const),
              hidden: entry.name.startsWith('.') || !!(attributes & 2),
              link: !!(attributes & 1024),
            };
          }),
          truncated: value.truncated,
        };
      }
      const entries: DirectoryEntry[] = [];
      let truncated = false;
      const handle = await fs.opendir(directory);
      for await (const entry of handle) {
        if (entries.length === directoryEntryLimit) {
          truncated = true;
          break;
        }
        entries.push({
          name: entry.name,
          kind: entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other',
          hidden: entry.name.startsWith('.'),
          link: entry.isSymbolicLink(),
        });
      }
      return { entries, truncated };
    } catch {
      throw new DocumentError(
        'DIRECTORY_READ_FAILED',
        process.platform === 'win32'
          ? tr('无法读取文件夹，请检查访问权限及 Windows 文件属性组件。')
          : tr('无法读取文件夹，请检查访问权限。'),
      );
    }
  };
}
