import { tr } from '../../shared/i18n';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { DocumentError } from '../../shared/contracts';
import { writeStateFile } from './atomic-state';
import type { BackupStore } from './backups';
import type { RecoveryStore } from './recovery';
import type { RecentFiles } from './recent-files';
import { inspectEntry, remap, withinPath, type EntryInfo } from './path-actions';

interface MoveRecord {
  schema: 1;
  source: EntryInfo;
  to: string;
  versionFiles: string[];
}
const invalid = () =>
  new DocumentError('MOVE_JOURNAL', tr('上次移动的记录需要检查，已保留记录和历史版本。'));

export class PathJournal {
  private file: string;
  constructor(
    profile: string,
    private backups: BackupStore,
    private recovery: RecoveryStore,
    private recent: RecentFiles,
  ) {
    this.file = path.join(profile, 'pending-move.json');
  }

  async prepare(source: EntryInfo, to: string) {
    await this.resume();
    const versionFiles: string[] = [];
    const candidate = source.directory ? await this.backups.versionCandidates() : null;
    if (!source.directory && (await this.backups.hasVersions(source.file)))
      versionFiles.push(source.file);
    const pending = candidate ? [source.file] : [];
    while (pending.length) {
      const file = pending.pop()!;
      if ((await inspectEntry(file)).directory) {
        const directory = await fs.opendir(file);
        for await (const child of directory) {
          if (child.isSymbolicLink()) continue;
          const entry = path.join(file, child.name);
          if (child.isDirectory()) pending.push(entry);
          else if (child.isFile() && candidate?.(entry) && (await this.backups.hasVersions(entry)))
            versionFiles.push(entry);
        }
      }
    }
    const record: MoveRecord = { schema: 1, source, to, versionFiles };
    await writeStateFile(this.file, JSON.stringify(record));
  }

  async resume() {
    let raw: string;
    try {
      const stat = await fs.lstat(this.file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw invalid();
      raw = await fs.readFile(this.file, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
      throw error;
    }
    const { schema, source, to, versionFiles } = JSON.parse(raw) as MoveRecord;
    if (
      schema !== 1 ||
      !path.isAbsolute(source.file) ||
      !path.isAbsolute(to) ||
      !Array.isArray(versionFiles) ||
      !versionFiles.every(
        (f) => typeof f === 'string' && path.normalize(f) === f && withinPath(source.file, f),
      )
    )
      throw invalid();
    const before = await inspectEntry(source.file).catch(() => null);
    const after = await inspectEntry(to).catch(() => null);
    if (after?.identity === source.identity && before?.identity !== source.identity) {
      for (const file of versionFiles)
        await this.backups.relocate(file, remap(file, source.file, to));
      await this.recovery.relocate(source.file, to);
      await this.recent.relocate(source.file, to);
    } else if (before?.identity !== source.identity) throw invalid();
    await fs.unlink(this.file);
  }
}
