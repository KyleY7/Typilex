import { tr } from '../shared/i18n';
import {
  Menu,
  dialog,
  shell,
  clipboard,
  type BrowserWindow,
  type MenuItemConstructorOptions,
} from 'electron';
import path from 'node:path';
import { DocumentError } from '../shared/contracts';
import {
  type PathAction,
  type PathResult,
  type PathTarget,
  type PathNotice,
  pathChannels,
} from '../shared/path-actions';
import type { FileService } from './files/file-service';
import type { FolderService } from './files/folders';
import type { PathJournal } from './files/path-journal';
import type { RecentFiles } from './files/recent-files';
import {
  validateCommand,
  validateTarget,
  inspectEntry,
  recheck,
  createEntry,
  moveExclusive,
  remap,
  withinPath,
  type EntryInfo,
} from './files/path-actions';

interface Registration {
  window: BrowserWindow;
  closedFiles: Array<{ path: string; id: string; encoding: string }>;
}
interface Dependencies {
  files: FileService;
  folders: FolderService;
  journal: PathJournal;
  recent: RecentFiles;
  helper: string;
  windows: Map<number, Registration>;
  track: (owner: number, id: string, file: string) => void;
  open: (file: string, owner: number) => Promise<import('../shared/contracts').OpenedDocument>;
}

export class PathCommands {
  constructor(private deps: Dependencies) {}
  private async entry(target: PathTarget, owner: number) {
    const { files, folders } = this.deps;
    const file =
      'documentId' in target
        ? files.getMetadata(target.documentId, owner).path
        : await folders.entry(target.entry, owner);
    if (!file) throw new DocumentError('UNSAVED', tr('请先保存文档。'));
    return inspectEntry(file);
  }
  async menu(reg: Registration, input: unknown) {
    const target = validateTarget(input);
    const entry = await this.entry(target, reg.window.webContents.id);
    const root = 'entry' in target && !target.entry.segments.length;
    return new Promise<PathAction | null>((resolve) => {
      const options: MenuItemConstructorOptions[] = [];
      const add = (action: PathAction, label: string, accelerator?: string) =>
        options.push({ label, accelerator, click: () => resolve(action) });
      if (entry.directory) {
        add('newFile', tr('新建 Markdown 文件…'));
        add('newFolder', tr('新建文件夹…'));
        options.push({ type: 'separator' });
      }
      if (!root) {
        add('rename', tr('重命名…'), 'F2');
        add('move', tr('移动到…'));
      }
      add('copyPath', tr('复制路径'));
      add('reveal', process.platform === 'darwin' ? tr('在访达中显示') : tr('在文件管理器中显示'));
      if (!root && 'entry' in target) {
        options.push({ type: 'separator' });
        add('trash', tr('移到回收站…'), 'Delete');
      }
      Menu.buildFromTemplate(options).popup({
        window: reg.window,
        callback: () => setImmediate(() => resolve(null)),
      });
    });
  }
  private publish(
    from: string,
    to: string | null,
    changes: Map<number, PathNotice['updates']>,
    warning?: string,
  ) {
    const roots = this.deps.folders.changes(from, to ?? undefined);
    for (const [owner, reg] of this.deps.windows) {
      reg.closedFiles = reg.closedFiles.flatMap((entry) =>
        !withinPath(from, entry.path)
          ? [entry]
          : to
            ? [{ ...entry, path: remap(entry.path, from, to) }]
            : [],
      );
      const updates = changes.get(owner) ?? [];
      if (reg.window.isDestroyed() || reg.window.webContents.isDestroyed()) continue;
      if (roots.has(owner) || updates.length)
        reg.window.webContents.send(pathChannels.changed, {
          root: roots.get(owner),
          updates,
          refresh: roots.has(owner),
          warning,
        } satisfies PathNotice);
    }
  }
  async perform(reg: Registration, input: unknown): Promise<PathResult> {
    const { target, action, name } = validateCommand(input);
    const { files, folders, helper, windows, journal, open, recent } = this.deps;
    const owner = reg.window.webContents.id;
    const source = await this.entry(target, owner);
    const verify = async () => {
      if (windows.get(owner) !== reg || reg.window.isDestroyed())
        throw new DocumentError('WINDOW_CLOSED', tr('窗口已关闭。'));
      const current = await this.entry(target, owner);
      if (current.file !== source.file || current.identity !== source.identity)
        throw new DocumentError('STALE_PATH', tr('所选项目已变化，请重新选择。'));
    };
    if (action === 'reveal') {
      shell.showItemInFolder(source.file);
      return {};
    }
    if (action === 'copyPath') {
      await clipboard.writeText(source.file);
      return {};
    }
    if (action === 'newFile' || action === 'newFolder') {
      await verify();
      const file = await createEntry(source, name!, action);
      const roots = folders.changes(file, file);
      for (const [id, root] of roots)
        windows.get(id)?.window.webContents.send(pathChannels.changed, {
          root,
          refresh: true,
          updates: [],
        } satisfies PathNotice);
      return action === 'newFile' ? { created: await open(file, owner) } : {};
    }
    let parent: EntryInfo | undefined;
    let to: string | null = null;
    if (action === 'trash') {
      const confirm = await dialog.showMessageBox(reg.window, {
        type: 'warning',
        buttons: [tr('取消'), tr('移到回收站')],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        message: source.directory
          ? tr('将整个文件夹及其中的所有内容移到回收站？')
          : tr('将此文件移到回收站？'),
        detail: source.file + tr('\n已打开的文档将保留在编辑器中。'),
      });
      if (confirm.response !== 1) return {};
    } else {
      let destination = path.dirname(source.file);
      if (action === 'move') {
        const choice = await dialog.showOpenDialog(reg.window, {
          title: tr('移动到'),
          properties: ['openDirectory', 'createDirectory'],
        });
        if (choice.canceled || !choice.filePaths[0]) return {};
        destination = choice.filePaths[0];
      }
      parent = await inspectEntry(destination);
      to = path.join(parent.file, name ?? path.basename(source.file));
      if (to === source.file) return {};
      if (withinPath(source.file, parent.file))
        throw new DocumentError('INVALID_MOVE', tr('无法把文件夹移到自身内部。'));
    }
    const changes = new Map<number, PathNotice['updates']>();
    let warning: string | undefined;
    await files.changePath(
      source,
      to,
      async () => {
        await verify();
        if (!to || !parent) {
          await recheck(source);
          await shell.trashItem(source.file);
          return;
        }
        await journal.prepare(source, to);
        try {
          await verify();
          await moveExclusive(helper, source, parent, path.basename(to));
        } catch (error) {
          await journal.resume().catch(() => undefined);
          throw error;
        }
      },
      (id, metadata, removed) => {
        const list = changes.get(id) ?? [];
        list.push({ metadata, removed });
        changes.set(id, list);
        if (metadata.path && !removed) this.deps.track(id, metadata.id, metadata.path);
      },
      async () => {
        try {
          if (to) await journal.resume();
          else await recent.relocate(source.file);
        } catch {
          warning = tr('磁盘操作已完成，历史或最近文件尚未全部更新，请检查用户数据目录。');
        }
        this.publish(source.file, to, changes, warning);
      },
    );
    return { warning };
  }
}
