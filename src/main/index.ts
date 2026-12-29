import { tr, setLocale } from '../shared/i18n';
import {
  app,
  clipboard,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  protocol,
  session,
  shell,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron';
import { RecoveryStore } from './files/recovery';
import { launchPaths } from './launch';
import { uploadBatch, detectUploader, commandArgs } from './uploads';
const uploads = new Map<number, AbortController>();
import { performImageAction } from './image-actions';
import { imageName, importImages } from './image-import';
import { editorDefaults } from '../shared/editor-settings';
let editorSettings = editorDefaults;
import { bind, overrides, type Shortcuts, type Binding } from '../shared/shortcuts';
import { prepareSpelling, spellingMenu, seedDictionary } from './spelling';
let spellingReady = false;
import type { EditorSnapshot, RevisionKey, RecoveryChoice } from '../shared/recovery';
import { PathCommands } from './path-commands';
import { PathJournal } from './files/path-journal';
import { pathChannels } from '../shared/path-actions';
import { randomBytes, randomUUID } from 'node:crypto';
import { TabTransfer, type WindowTarget } from './files/tab-transfer';
import type { TransferRequest, TransferAck } from '../shared/transfer';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { FolderSearch } from './files/folder-search';
import {
  channels,
  closedFileLimit,
  DocumentError,
  type AppCommand,
  type Result,
} from '../shared/contracts';
import { paragraphActions } from '../shared/markdown/generation-options';
import { formatActions } from '../shared/markdown/format-actions';
import { ImageLoader } from './images';
import { cancelPreviewChannel, imageChannel } from '../shared/image-contracts';
import { imageNetwork } from './image-network';
import { FileService } from './files/file-service';
import { exportOutput, selectPandoc } from './export-output';
import { DocumentWatcher, diskRequest } from './files/document-watcher';
import { Preferences } from './files/preferences';
import { ThemeFolder } from './themes';
import { BackupStore, validateVersionRequest } from './files/backups';
import { RecentFiles, decodeLegacyRecentFiles } from './files/recent-files';
import { AppStateFile } from './files/state-file';
import { FolderService, validateFolderReference, validateFolderRead } from './files/folders';
import { createDirectoryReader } from './files/directory-reader';
import { folderChannels } from '../shared/folders';
import type { SaveRequest } from '../shared/contracts';
import { DiagramRenderer } from './diagram-renderer';
import { diagramChannels } from '../shared/diagram-contracts';
import {
  externalUrl,
  isTrustedFrameUrl,
  requiredString,
  safeResourcePath,
  validateSaveRequest,
  validateDroppedPaths,
} from './security';

interface WindowRegistration {
  classic: boolean;
  launches: string[][];
  window: BrowserWindow;
  token: string;
  nonce: string;
  url: string;
  allowClose: boolean;
  closedFiles: Array<{ id: string; path: string; encoding: string }>;
}

const registrations = new Map<number, WindowRegistration>();
let transfers: TabTransfer;
let files: FileService;
let recovery: RecoveryStore;
let recoveryWarning: string | undefined;
let interrupted = false;
const watcher = new DocumentWatcher((owner, id) => {
  const window = registrations.get(owner)?.window;
  if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
    window.webContents.send(channels.diskHint, id);
});
let preferences: Preferences;
let themeFolder: ThemeFolder;
function broadcastSettings(channel: string, value: unknown) {
  for (const { window } of registrations.values())
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send(channel, value);
}
let backups: BackupStore;
let diagrams: DiagramRenderer;
let images: ImageLoader;
let recent: RecentFiles;
let folders: FolderService;
let search: FolderSearch;
let paths: PathCommands;
const rendererRoot = path.resolve(__dirname, '../renderer');

// Chromium gates this clock on Windows 11 24H2+. Keep VSync and frame limits intact.
if (process.platform === 'win32') {
  // Keep hardware compositing and VSync, using the alternate Windows swap path.
  app.commandLine.appendSwitch('disable-direct-composition');
  const clock = 'UseCompositorClockVSyncInterval';
  const features = app.commandLine.getSwitchValue('enable-features');
  const disabled = app.commandLine.getSwitchValue('disable-features');
  if (
    ![features, disabled].some((list) =>
      list.split(',').some((name) => name.trim().split(/[<:]/)[0] === clock),
    )
  ) {
    app.commandLine.appendSwitch('enable-features', [features, clock].filter(Boolean).join(','));
  }
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'myeditor',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

const userDataOverride = app.commandLine.getSwitchValue('user-data-dir');
if (userDataOverride) app.setPath('userData', path.resolve(userDataOverride));
app.setName('Typilex');
const initialPaths = launchPaths(process.argv.slice(process.defaultApp ? 2 : 1), process.cwd());
if (!app.requestSingleInstanceLock({ paths: initialPaths })) app.exit(0);
const earlyLaunches: string[][] = initialPaths.length ? [initialPaths] : [];
let initialized = false;
const dictionaryReady = seedDictionary();
function enqueueLaunch(paths: string[]) {
  const available = [...registrations.values()].filter(
    (r) => !r.allowClose && !r.window.isDestroyed(),
  );
  const target = available.find((r) => r.window.isFocused()) ?? available[0];
  if (target) {
    const { window } = target;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    if (paths.length) {
      target.launches.push(paths);
      window.webContents.send(channels.command, 'window.launch');
    }
  } else {
    if (paths.length) earlyLaunches.push(paths);
    if (initialized) void createWindow();
  }
}
app.on('second-instance', (_event, argv, cwd, data) => {
  const received = (data as { paths?: unknown })?.paths;
  enqueueLaunch(
    Array.isArray(received) && received.every((p) => typeof p === 'string' && path.isAbsolute(p))
      ? received
      : launchPaths(argv.slice(process.defaultApp ? 2 : 1), cwd),
  );
});
app.on('open-file', (event, file) => {
  event.preventDefault();
  if (path.isAbsolute(file)) enqueueLaunch([file]);
});

function contentSecurityPolicy(nonce: string, diagram = false): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    `style-src 'self' 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'",
    "worker-src 'self'",
    "connect-src 'none'",
    diagram ? "img-src 'none'" : "img-src 'self' data: blob:",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-src 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function mimeType(file: string): string {
  const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2',
    '.png': 'image/png',
  };
  return types[path.extname(file)] ?? 'application/octet-stream';
}

function registerProtocol(): void {
  protocol.handle('myeditor', async (request) => {
    try {
      const url = new URL(request.url);
      if (!['app', 'diagram'].includes(url.hostname) || request.method !== 'GET')
        return new Response(null, { status: 403 });
      const match = /^\/w\/([^/]+)\/(.+)$/.exec(decodeURIComponent(url.pathname));
      const registration =
        url.hostname === 'app'
          ? [...registrations.values()].find((item) => item.token === match?.[1])
          : diagrams?.resource?.token === match?.[1]
            ? diagrams.resource
            : undefined;
      if (!match || !registration) return new Response(null, { status: 404 });
      const resource = safeResourcePath(rendererRoot, match[2]);
      const bytes = await readFile(resource);
      const headers: Record<string, string> = {
        'Content-Type': mimeType(resource),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      };
      if (path.extname(resource) === '.html') {
        registration.nonce = randomBytes(24).toString('base64');
        headers['Content-Security-Policy'] = contentSecurityPolicy(
          registration.nonce,
          url.hostname === 'diagram',
        );
        const html = bytes
          .toString('utf8')
          .replace('<head>', `<head><meta name="csp-nonce" content="${registration.nonce}">`);
        return new Response(html, { headers });
      }
      return new Response(new Uint8Array(bytes), { headers });
    } catch {
      return new Response('Resource unavailable', { status: 404 });
    }
  });
}

function trustedRegistration(event: IpcMainInvokeEvent): WindowRegistration {
  const registration = registrations.get(event.sender.id);
  if (
    !registration ||
    event.senderFrame !== event.sender.mainFrame ||
    !event.senderFrame ||
    !isTrustedFrameUrl(event.senderFrame.url, registration.url)
  ) {
    throw new DocumentError('UNTRUSTED_SENDER', tr('已拒绝不受信任的调用来源。'));
  }
  return registration;
}

function handle<T>(
  channel: string,
  operation: (registration: WindowRegistration, argument: unknown) => T | Promise<T>,
): void {
  ipcMain.handle(channel, async (event, argument: unknown): Promise<Result<T>> => {
    let owner: number | undefined;
    try {
      const registration = trustedRegistration(event);
      owner = event.sender.id;
      const value = await operation(registration, argument);
      if (registrations.get(owner) !== registration || registration.window.isDestroyed()) {
        files.releaseOwner(owner);
        watcher.releaseOwner(owner);
        folders.releaseOwner(owner);
        search.cancel(owner);
        throw new DocumentError('WINDOW_CLOSED', tr('操作所属窗口已关闭。'));
      }
      return { ok: true, value };
    } catch (error) {
      if (owner !== undefined && !registrations.has(owner)) {
        files.releaseOwner(owner);
        watcher.releaseOwner(owner);
        folders.releaseOwner(owner);
        search.cancel(owner);
      }
      return {
        ok: false,
        error: {
          code: error instanceof DocumentError ? error.code : 'OPERATION_FAILED',
          message: error instanceof Error ? error.message : tr('操作未能完成。'),
        },
      };
    }
  });
}

async function openSelection(registration: WindowRegistration, paths: string[], drop = false) {
  const documents = [];
  const failures: string[] = [];
  const owner = registration.window.webContents.id;
  let folder = null;
  for (const file of paths) {
    try {
      if (drop && (await stat(file)).isDirectory()) {
        if (folder) failures.push(tr('每个窗口只打开一个文件夹，已跳过 ') + path.basename(file));
        else folder = await folders.grant(file, owner);
        continue;
      }
      try {
        documents.push(await openGrantedFile(file, owner));
      } catch (error) {
        if (
          !(error instanceof DocumentError) ||
          !['ENCODING_UNCERTAIN', 'ENCODING_INVALID'].includes(error.code)
        )
          throw error;
        const encodings = ['UTF-8', 'GB18030', 'UTF-16LE', 'UTF-16BE', 'Windows-1252'];
        const choice = await dialog.showMessageBox(registration.window, {
          type: 'question',
          message: tr('请选择“{0}”的编码', path.basename(file)),
          detail: error.message,
          buttons: [...encodings, tr('取消')],
          cancelId: encodings.length,
          noLink: true,
        });
        if (choice.response < encodings.length) {
          documents.push(await openGrantedFile(file, owner, encodings[choice.response]));
        }
      }
    } catch (error) {
      failures.push(
        `${path.basename(file)}：${error instanceof Error ? error.message : tr('打开失败')}`,
      );
    }
  }
  if (failures.length && !documents.length && !folder)
    throw new DocumentError('FILE_OPEN_FAILED', failures.join('\n'));
  return { documents, folder, warnings: failures };
}

async function readVersions<T>(
  registration: WindowRegistration,
  id: string,
  read: (file: string) => Promise<T>,
) {
  const owner = registration.window.webContents.id;
  const file = files.getMetadata(id, owner).path;
  if (!file) throw new DocumentError('NO_FILE', tr('请先保存文档。'));
  const result = await read(file);
  if (files.getMetadata(id, owner).path !== file)
    throw new DocumentError('STALE_FILE', tr('文档路径已更改，请重新打开历史版本。'));
  return result;
}

function registerIpc(helperPath: string): void {
  handle(channels.detectUploader, () => detectUploader());
  handle(channels.cancelUpload, ({ window }) => {
    uploads.get(window.webContents.id)?.abort();
    return null;
  });
  handle(channels.uploadImages, async ({ window }, arg) => {
    const { id, sources } = (arg ?? {}) as { id: string; sources: unknown };
    const owner = window.webContents.id;
    if (typeof id !== 'string' || uploads.has(owner))
      throw new DocumentError('UPLOAD', tr('请等待当前上传结束。'));
    const doc = files.getMetadata(id, owner).path;
    const controller = new AbortController();
    uploads.set(owner, controller);
    try {
      return await uploadBatch(
        sources,
        doc,
        editorSettings,
        controller.signal,
        async (detail) =>
          (
            await dialog.showMessageBox(window, {
              type: 'question',
              message: tr('将下列本地图片交给上传程序？'),
              detail,
              buttons: [tr('上传'), tr('取消')],
              defaultId: 1,
              cancelId: 1,
              noLink: true,
            })
          ).response === 0,
        (done, total) => {
          if (!window.isDestroyed()) window.webContents.send(channels.uploadProgress, done, total);
        },
        () => !window.isDestroyed() && files.getMetadata(id, owner).path === doc,
      );
    } finally {
      uploads.delete(owner);
    }
  });
  handle(channels.imageAction, ({ window }, arg) =>
    performImageAction(
      window,
      arg,
      (id) => files.getMetadata(id, window.webContents.id).path,
      helperPath,
      editorSettings.relativeImages,
    ),
  );
  handle(channels.licenses, async () =>
    JSON.parse(await readFile(path.resolve(__dirname, '../legal.json'), 'utf8')),
  );
  handle(channels.takeLaunch, async (registration) => {
    const paths = registration.launches.shift();
    if (!paths) return null;
    if (paths.length > 256)
      throw new DocumentError('INVALID_ARGUMENT', tr('每次最多打开 256 个路径。'));
    return openSelection(registration, validateDroppedPaths(paths), true);
  });
  handle(pathChannels.menu, (reg, arg) => paths.menu(reg, arg));
  handle(pathChannels.perform, (reg, arg) => paths.perform(reg, arg));
  handle(channels.detachTab, (reg, arg) =>
    transfers.detach(arg as TransferRequest, reg.window.webContents.id),
  );
  handle(channels.acceptTab, (reg, arg) =>
    transfers.accept(reg.window.webContents.id, arg as TransferAck),
  );
  handle(channels.rejectTab, (reg, arg) => transfers.reject(reg.window.webContents.id, arg));
  handle(channels.snapshotDraft, (registration, arg) =>
    recovery.persist(arg as EditorSnapshot, registration.window.webContents.id),
  );
  handle(channels.clearDraft, (registration, arg) =>
    recovery.clear(arg as RevisionKey, registration.window.webContents.id),
  );
  handle(channels.listDrafts, () => recovery.list());
  handle(channels.previewDraft, async (_registration, arg) => {
    const record = await recovery.inspect(arg as RecoveryChoice);
    return files.previewRecovery(record.metadata, record.snapshot.text);
  });
  handle(channels.discardDraft, async (_registration, arg) => {
    await recovery.discard(arg as RecoveryChoice);
    return null;
  });
  handle(channels.restoreDraft, (registration, arg) =>
    recovery.claim(arg as RecoveryChoice, async ({ metadata, snapshot }) => {
      const owner = registration.window.webContents.id;
      const ownershipEpoch = snapshot.ownershipEpoch + 1;
      const document = await files.restoreRecovery(metadata, owner, ownershipEpoch);
      if (document.path) watcher.track(owner, document.id, document.path);
      return {
        document,
        snapshot: { ...snapshot, ownershipEpoch },
        originalPath: metadata.path,
        defaultLineEnding: metadata.defaultLineEnding,
      };
    }),
  );
  handle(channels.checkDisk, (registration, arg) =>
    files.checkDisk(diskRequest(arg, false), registration.window.webContents.id),
  );
  handle(channels.adoptDisk, async (registration, arg) => {
    const request = diskRequest(arg, true);
    const opened = await files.adoptDisk(request, registration.window.webContents.id);
    if (request.encoding) {
      const warning = await rememberRecent(opened.path, opened.encoding);
      if (warning) opened.warnings.push(warning);
    }
    return opened;
  });
  handle(channels.listVersions, (registration, arg) =>
    readVersions(registration, requiredString(arg, tr('文档标识'), 128), (file) =>
      backups.list(file),
    ),
  );
  handle(channels.previewVersion, (registration, arg) => {
    const { id, versionId, encoding } = validateVersionRequest(arg);
    return readVersions(registration, id, (file) => backups.preview(file, versionId, encoding));
  });
  handle(channels.dropFiles, async (registration, argument) => {
    const {
      paths,
      id,
      hint = '',
    } = (argument ?? {}) as { paths: unknown; id?: string; hint?: string };
    if (
      !Array.isArray(paths) ||
      !paths.length ||
      paths.length > 256 ||
      typeof hint !== 'string' ||
      hint.length > 2048 ||
      !paths.every((p) => typeof p === 'string' || p instanceof Uint8Array)
    )
      throw new DocumentError('INVALID_DROP', tr('无效的拖放内容。'));
    const selected = paths.filter((p) => typeof p !== 'string' || imageName(p));
    const others = paths.filter((p) => typeof p === 'string' && !imageName(p));
    let imports: { images: string[]; warnings: string[] } = { images: [], warnings: [] };
    if (selected.length) {
      const owner = registration.window.webContents.id;
      if (typeof id !== 'string') throw new DocumentError('NO_FILE', tr('请先打开可编辑的文档。'));
      const doc = files.getMetadata(id, owner).path;
      imports = await importImages(
        selected,
        doc,
        hint,
        editorSettings,
        async (message, detail) =>
          (
            await dialog.showMessageBox(registration.window, {
              type: 'question',
              message,
              detail,
              buttons: [tr('允许'), tr('取消')],
              defaultId: 1,
              cancelId: 1,
              noLink: true,
            })
          ).response === 0,
        () => files.getMetadata(id, owner).path === doc,
      );
    }
    const result = others.length
      ? await openSelection(registration, validateDroppedPaths(others), true).catch((error) => ({
          documents: [],
          folder: null,
          warnings: [String(error)],
        }))
      : { documents: [], folder: null, warnings: [] };
    return {
      ...result,
      images: imports.images,
      warnings: [...imports.warnings, ...result.warnings],
    };
  });
  handle(channels.toggleWindow, ({ window }, option) => {
    if (option === 'pin') {
      window.setAlwaysOnTop(!window.isAlwaysOnTop());
      return window.isAlwaysOnTop();
    }
    if (option === 'fullscreen') {
      const next = !window.isFullScreen();
      window.setFullScreen(next);
      return next;
    }
    throw new DocumentError('INVALID_WINDOW_OPTION', tr('无效的窗口操作。'));
  });
  handle(channels.spellingMenu, ({ window }, request) => spellingMenu(window, request));
  handle(channels.unknownWords, async ({ window }, words) => {
    if (
      !Array.isArray(words) ||
      words.length > 128 ||
      !words.every((w) => typeof w === 'string' && w.length <= 64)
    )
      throw new DocumentError('INVALID_WORD', tr('词数超出限制。'));
    const known = new Set(await window.webContents.session.listWordsInSpellCheckerDictionary());
    return words.map((w) => !known.has(w));
  });
  handle(channels.themeFolder, async (_registration, open) => {
    if (typeof open !== 'boolean')
      throw new DocumentError('INVALID_ARGUMENT', tr('主题目录请求无效。'));
    const list = await themeFolder.load();
    if (open) {
      const error = await shell.openPath(themeFolder.directory);
      if (error) throw new DocumentError('THEME_FOLDER', error);
    }
    return list;
  });
  handle(channels.saveAppearance, async (_registration, value) => {
    const settings = await preferences.updateAppearance(value);
    broadcastSettings(channels.appearanceChanged, settings);
    return null;
  });
  handle(channels.saveShortcuts, async (_registration, value) => {
    let rows: Binding[];
    try {
      rows = bind(shortcuts.rows, value);
    } catch (error) {
      throw new DocumentError('INVALID_ARGUMENT', String(error));
    }
    const config = overrides(rows);
    await preferences.updateShortcuts(config);
    installMenu(config);
    broadcastSettings(channels.shortcutsChanged, shortcuts);
    return null;
  });
  handle(channels.saveEditor, async (_registration, value) => {
    if (
      value &&
      typeof value === 'object' &&
      'uploader' in value &&
      value.uploader === 'command' &&
      'uploadArgs' in value &&
      typeof value.uploadArgs === 'string'
    )
      commandArgs(value.uploadArgs);
    editorSettings = await preferences.updateEditor(value);
    setLocale(editorSettings.locale);
    installMenu(overrides(shortcuts.rows));
    broadcastSettings(channels.editorChanged, editorSettings);
    return null;
  });
  handle(channels.windowAppearance, (registration, value) => {
    const { theme, color: paper } = (value ?? {}) as { theme?: unknown; color?: unknown };
    if (theme !== 'light' && theme !== 'dark')
      throw new DocumentError('INVALID_APPEARANCE', tr('无效的外观设置。'));
    const color =
      typeof paper === 'string' && /^#[a-f0-9]{6}$/i.test(paper)
        ? paper
        : theme === 'dark'
          ? '#141413'
          : '#fbf9f4';
    registration.window.setBackgroundColor(color);
    if (process.platform !== 'darwin' && !registration.classic)
      registration.window.setTitleBarOverlay({
        color,
        symbolColor: theme === 'dark' ? '#fbf9f4' : '#141413',
      });
    return null;
  });
  handle(imageChannel, (registration, argument) =>
    images.load(argument, registration.window.webContents.id),
  );
  handle(cancelPreviewChannel, (registration, argument) => {
    images.cancelPreviews(
      registration.window.webContents.id,
      requiredString(argument, tr('文档标识'), 128),
    );
    return null;
  });
  handle(diagramChannels.render, (registration, source) =>
    diagrams.render(source, registration.window.webContents.id),
  );
  handle(channels.setAutosave, async (_registration, argument) => {
    const settings = await preferences.update(argument);
    for (const { window } of registrations.values()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed())
        window.webContents.send(channels.autosave, settings);
    }
    return settings;
  });
  handle(channels.bootstrap, async (registration) => ({
    editor: editorSettings,
    shortcuts,
    launchPending: registration.launches.length > 0,
    appearance: await preferences.appearance().catch(() => undefined),
    ...(await preferences.load().then(
      (autosave) => ({ autosave }),
      () => ({ autosaveWarning: tr('无法读取 config.json5，自动保存已关闭，原配置文件已保留。') }),
    )),
    incoming: transfers.bootstrap(registration.window.webContents.id),
    recovery: recovery.list(),
    recoveryWarning,
    version: app.getVersion(),
    platform: process.platform,
    nonce: registration.nonce,
    milestone: 'M6' as const,
  }));
  handle(channels.newDocument, (registration) =>
    files.newDocument(registration.window.webContents.id),
  );
  handle(channels.recentFiles, () => recent.list());
  handle(channels.reopenClosed, async (registration, argument) => {
    if (argument !== undefined)
      throw new DocumentError('INVALID_ARGUMENT', tr('重新打开不接受外部路径。'));
    const entry = registration.closedFiles.pop();
    if (!entry) return null;
    const document = await openGrantedFile(
      entry.path,
      registration.window.webContents.id,
      entry.encoding,
    );
    return { previousId: entry.id, document };
  });
  handle(folderChannels.open, async (registration) => {
    const choice = await dialog.showOpenDialog(registration.window, {
      title: tr('打开文件夹'),
      properties: ['openDirectory'],
    });
    if (choice.canceled || !choice.filePaths[0]) return null;
    return folders.grant(choice.filePaths[0], registration.window.webContents.id);
  });
  handle(folderChannels.read, (registration, argument) =>
    folders.list(validateFolderRead(argument), registration.window.webContents.id),
  );
  handle(channels.searchFolder, ({ window }, argument) =>
    search.request(window.webContents.id, argument),
  );
  handle(folderChannels.openDocument, async (registration, argument) => {
    const owner = registration.window.webContents.id;
    return openGrantedFile(await folders.file(validateFolderReference(argument), owner), owner);
  });
  handle(channels.openRecent, async (registration, argument) => {
    const entry = await recent.get(requiredString(argument, tr('最近文件标识'), 128));
    return openGrantedFile(entry.path, registration.window.webContents.id, entry.encoding);
  });
  handle(channels.clearRecent, async (registration) => {
    try {
      await recent.clear();
    } catch (error) {
      if (!(error instanceof DocumentError) || error.code !== 'STATE_INVALID') throw error;
      const choice = await dialog.showMessageBox(registration.window, {
        type: 'warning',
        message: tr('应用状态文件已损坏'),
        detail: tr(
          '重置前将保留原始状态文件备份。重置会清空最近文件、窗口及每份文件的界面状态，当前打开的文档内容不受影响。',
        ),
        buttons: [tr('备份并重置'), tr('取消')],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (choice.response !== 0) return false;
      await recent.clear(true);
    }
    for (const entry of registrations.values()) entry.closedFiles.length = 0;
    return true;
  });
  handle(channels.openDocuments, async (registration) => {
    const selection = await dialog.showOpenDialog(registration.window, {
      title: tr('打开 Markdown 文档'),
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: tr('Markdown 与文本'), extensions: ['md', 'markdown', 'mdown', 'mkd', 'txt'] },
        { name: tr('所有文件'), extensions: ['*'] },
      ],
    });
    if (selection.canceled) return [];
    const { documents, warnings: failures } = await openSelection(
      registration,
      selection.filePaths,
    );
    if (documents[0]) documents[0].warnings.push(...failures);
    return documents;
  });
  handle(channels.exportDocument, (registration, argument) =>
    exportOutput(registration.window, files, argument),
  );
  handle(channels.saveDocument, async (registration, argument) => {
    const request = validateSaveRequest(argument);
    const owner = registration.window.webContents.id;
    if ((request.ownershipEpoch ?? 0) !== files.grant(request.id, owner).ownershipEpoch)
      throw new DocumentError('STALE_OWNER', tr('文档已移窗，请在新窗口保存。'));
    const current = files.getMetadata(request.id, owner);
    if (
      request.automatic &&
      (!current.path || request.encoding !== current.encoding || request.bom !== current.bom)
    )
      throw new DocumentError('INVALID_AUTOSAVE', tr('自动保存仅适用于已命名且编码未变的文档。'));
    let target: string | undefined;
    if (!current.path || request.saveAs || request.copyOnly) {
      const parts = path.parse(current.path ?? current.name);
      const selection = await dialog.showSaveDialog(registration.window, {
        title: request.copyOnly
          ? tr('保存副本')
          : request.saveAs
            ? tr('文档另存为')
            : tr('保存 Markdown 文档'),
        defaultPath: request.copyOnly
          ? path.join(parts.dir, parts.name + tr(' - 副本') + (parts.ext || '.md'))
          : (current.path ?? current.name),
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      });
      if (selection.canceled || !selection.filePath) {
        return { ...current, revision: request.revision, cancelled: true };
      }
      target = selection.filePath;
    }
    try {
      return await saveGrantedDocument(request, owner, target);
    } catch (error) {
      if (
        !request.automatic &&
        error instanceof DocumentError &&
        error.code === 'ENCODING_UNREPRESENTABLE'
      ) {
        const choice = await dialog.showMessageBox(registration.window, {
          type: 'question',
          message: tr('新增字符无法使用原编码保存'),
          detail: tr('可以将这份文档转换为 UTF-8 后保存，或取消并保留未保存内容。'),
          buttons: [tr('转为 UTF-8 保存'), tr('取消')],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        });
        if (choice.response !== 0)
          return { ...current, revision: request.revision, cancelled: true };
        return saveGrantedDocument({ ...request, encoding: 'UTF-8', bom: false }, owner, target);
      }
      throw error;
    }
  });
  handle(channels.releaseDocument, (registration, argument) => {
    const owner = registration.window.webContents.id,
      id = requiredString(argument, tr('文档标识'), 128);
    const { path, encoding } = files.getMetadata(id, owner);
    images.release(owner, id);
    watcher.release(owner, id);
    files.releaseDocument(id, owner);
    if (path) {
      const stack = registration.closedFiles;
      stack.push({ id, path, encoding });
      if (stack.length > closedFileLimit) stack.shift();
    }
    return null;
  });
  handle(channels.confirmClose, async (registration, argument) => {
    const name = requiredString(argument, tr('文档名称'), 1024);
    const choice = await dialog.showMessageBox(registration.window, {
      type: 'question',
      message: tr('保存“{0}”的修改？', name),
      detail: tr('尚未保存的修改将在关闭后丢失。'),
      buttons: [tr('保存'), tr('不保存'), tr('取消')],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    return (['save', 'discard', 'cancel'] as const)[choice.response] ?? 'cancel';
  });
  handle(channels.windowReadyToClose, (registration) => {
    registration.allowClose = true;
    setImmediate(() => registration.window.close());
    return null;
  });
  handle(channels.openExternal, async (_registration, argument) => {
    await shell.openExternal(externalUrl(argument));
    return null;
  });
  handle(channels.writeClipboard, async (_registration, argument) => {
    await clipboard.writeText(requiredString(argument, tr('复制内容'), 128 * 1024 * 1024));
    return null;
  });
}

async function openGrantedFile(file: string, owner: number, encoding?: string) {
  const started = performance.now();
  const opened = await files.openFile(file, owner, encoding);
  if (opened.path) watcher.track(owner, opened.id, opened.path);
  // Bounded local performance timeline, with no path/content and no network reporting.
  performance.clearMeasures('myeditor.file.open');
  performance.measure('myeditor.file.open', {
    start: started,
    end: performance.now(),
    detail: { id: opened.id, ...files.getOpenTimings(opened.id, owner) },
  });
  const warning = await rememberRecent(opened.path, opened.encoding);
  if (warning) opened.warnings.push(warning);
  return opened;
}

async function rememberRecent(file: string | null, encoding: string): Promise<string | undefined> {
  if (!file) return;
  try {
    await recent.remember(file, Date.now(), encoding);
  } catch {
    return tr('文档操作已完成，但最近文件目录未能更新；请在快速打开中检查或清空列表。');
  }
}

async function saveGrantedDocument(request: SaveRequest, owner: number, target?: string) {
  const saved = await files.saveDocument(request, owner, target);
  // Enqueue the recent entry before a queued rename can migrate it.
  const remembered = rememberRecent(saved.path, saved.encoding);
  if (!request.copyOnly && saved.path) watcher.track(owner, saved.id, saved.path);
  if (!request.copyOnly) {
    const { ownershipEpoch } = files.grant(saved.id, owner);
    try {
      await recovery.clear({ id: saved.id, revision: saved.revision, ownershipEpoch }, owner);
    } catch {
      return { ...saved, warnings: [tr('文档已保存，但未能清理恢复记录。')] };
    }
  }
  const warning = await remembered;
  return warning ? { ...saved, warnings: [warning] } : saved;
}

function sendCommand(command: AppCommand): void {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && registrations.has(focused.webContents.id)) {
    focused.webContents.send(channels.command, command);
  }
}

let shortcuts: Shortcuts = { rows: [] };
function installMenu(config: unknown): void {
  const entries: Array<{ row: Binding; item: MenuItemConstructorOptions }> = [];
  const command = (
    label: string,
    id: AppCommand,
    accelerator?: string,
  ): MenuItemConstructorOptions => {
    const item: MenuItemConstructorOptions = {
      label,
      accelerator,
      click: () => sendCommand(id),
    };
    entries.push({ item, row: { label, id, original: accelerator ?? '', key: accelerator ?? '' } });
    return item;
  };
  const template: MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        command('新建文档', 'file.new', 'CmdOrCtrl+N'),
        command('打开…', 'file.open', 'CmdOrCtrl+O'),
        command('打开文件夹…', 'file.openFolder'),
        command('快速打开…', 'file.quickOpen', 'CmdOrCtrl+P'),
        command('重新打开已关闭的文件', 'file.reopenClosed', 'CmdOrCtrl+Shift+T'),
        { type: 'separator' },
        command('保存', 'file.save', 'CmdOrCtrl+S'),
        command('另存为…', 'file.saveAs', 'CmdOrCtrl+Shift+S'),
        command('保存副本…', 'file.saveCopy'),
        command('导出与页面设置…', 'file.export'),
        command('上传全部本地图片…', 'file.upload'),
        command('使用上次设置导出…', 'file.lastExport'),
        command('导出并覆盖上次文件…', 'file.overwriteExport'),
        {
          label: '选择 Pandoc 程序…',
          click: () => {
            const parent = BrowserWindow.getFocusedWindow();
            if (parent && registrations.has(parent.webContents.id))
              void selectPandoc(parent).catch((error) =>
                dialog.showErrorBox('Pandoc', String(error)),
              );
          },
        },
        command('导出 HTML（当前主题）…', 'file.html'),
        command('导出 HTML（无主题）…', 'file.plainHtml'),
        command('导出 PDF…', 'file.pdf'),
        command('导出整页 PNG…', 'file.png'),
        command('打印…', 'file.print'),
        command('重命名…', 'file.rename'),
        command('移动到…', 'file.move'),
        command('复制路径', 'file.copyPath'),
        command('在文件管理器中显示', 'file.reveal'),
        command('历史版本与恢复…', 'file.versions'),
        command('恢复未保存的文档…', 'file.recovery'),
        command('自动保存设置…', 'file.autosave'),
        { type: 'separator' },
        command('将标签移到新窗口', 'file.detach', 'CmdOrCtrl+Shift+N'),
        command('关闭文档', 'file.close', 'CmdOrCtrl+W'),
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        command('撤销', 'editor.undo', 'CmdOrCtrl+Z'),
        command('重做', 'editor.redo', 'CmdOrCtrl+Shift+Z'),
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        command('复制为富文本', 'editor.copyRich'),
        command('复制为 Markdown', 'editor.copyMarkdown'),
        command('复制为 HTML', 'editor.copyHtml'),
        command('切换默认复制格式', 'editor.toggleCopy'),
        { role: 'paste', label: '粘贴' },
        {
          label: '粘贴为纯文本',
          click: () => {
            const target = BrowserWindow.getFocusedWindow()?.webContents;
            if (!target || !registrations.has(target.id)) return;
            target.send(channels.command, 'editor.pastePlain');
            target.pasteAndMatchStyle();
          },
        },
        command('全选', 'editor.selectAll', 'CmdOrCtrl+A'),
        command('选中当前行', 'editor.selectLine'),
        command('选中当前词', 'editor.selectWord'),
        command('跳转到文首', 'editor.start'),
        command('跳转到文末', 'editor.end'),
        command('查找', 'editor.find', 'CmdOrCtrl+F'),
        command('替换', 'editor.replace', 'CmdOrCtrl+H'),
      ],
    },
    {
      label: '段落',
      submenu: paragraphActions.map(([id, label, , accelerator]) =>
        command(label, id, accelerator),
      ),
    },
    {
      label: '格式',
      submenu: [
        ...formatActions.map(([id, label, , accelerator]) => command(label, id, accelerator)),
        command('清除格式', 'editor.clearFormat', 'CmdOrCtrl+\\'),
      ],
    },
    {
      label: '视图',
      submenu: [
        command('切换源码模式', 'view.source', 'CmdOrCtrl+/'),
        command('只读模式', 'view.readOnly'),
        command('主题与字体…', 'view.appearance'),
        command('偏好设置…', 'view.preferences', 'CmdOrCtrl+,'),
        command('快捷键…', 'view.shortcuts'),
        command('专注模式', 'view.focus'),
        command('打字机模式', 'view.typewriter'),
        command('拼写检查', 'view.spelling'),
        command('显示或隐藏工具栏', 'view.toolbar'),
        command('显示或隐藏状态栏', 'view.statusbar'),
        command('窗口置顶', 'view.pin'),
        command('切换全屏', 'view.fullscreen', 'F11'),
        command('放大', 'view.zoomIn', 'CmdOrCtrl+Shift+='),
        command('缩小', 'view.zoomOut', 'CmdOrCtrl+Shift+-'),
        command('恢复缩放', 'view.zoomReset', 'CmdOrCtrl+Shift+0'),
        command('文档列表', 'view.documents'),
        command('文件树', 'view.files'),
        command('大纲', 'view.outline', 'CmdOrCtrl+Shift+O'),
        command('搜索', 'view.search', 'CmdOrCtrl+Shift+F'),
      ],
    },
    {
      label: '帮助',
      submenu: [command('关于 Typilex', 'view.about')],
    },
  ];
  if (process.platform === 'darwin') template.unshift({ role: 'appMenu' });
  const rows = entries.map((e) => e.row);
  try {
    shortcuts = { rows: bind(rows, config) };
  } catch (error) {
    shortcuts = { rows, warning: String(error) };
  }
  entries.forEach(({ item }, i) => {
    item.accelerator = shortcuts.rows[i]!.key || undefined;
  });
  function translate(items: MenuItemConstructorOptions[]) {
    for (const item of items) {
      if (item.label) item.label = tr(item.label);
      if (Array.isArray(item.submenu)) translate(item.submenu);
    }
  }
  translate(template);
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createWindow(bind?: (target: WindowTarget) => void): Promise<void> {
  const window = new BrowserWindow({
    width: 1240,
    height: 850,
    minWidth: 760,
    minHeight: 480,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#141413' : '#fbf9f4',
    titleBarStyle: editorSettings.classic ? 'default' : 'hidden',
    ...(!editorSettings.classic && process.platform !== 'darwin'
      ? {
          titleBarOverlay: {
            color: nativeTheme.shouldUseDarkColors ? '#141413' : '#fbf9f4',
            symbolColor: nativeTheme.shouldUseDarkColors ? '#fbf9f4' : '#141413',
            height: 48,
          },
        }
      : {}),
    autoHideMenuBar: !editorSettings.classic,
    title: 'Typilex',
    icon: path.join(
      app.isPackaged ? app.getAppPath() : path.resolve(__dirname, '../..'),
      'build/icon.png',
    ),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: spellingReady,
    },
  });
  const token = randomUUID();
  const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
  const registration: WindowRegistration = {
    classic: editorSettings.classic,
    launches: bind ? [] : earlyLaunches.splice(0),
    window,
    token,
    nonce: randomBytes(24).toString('base64'),
    url: devUrl ?? `myeditor://app/w/${token}/index.html`,
    allowClose: false,
    closedFiles: [],
  };
  registrations.set(window.webContents.id, registration);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedFrameUrl(url, registration.url)) event.preventDefault();
  });
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  const leavingWindow = () => {
    if (!registration.allowClose && !window.webContents.isDestroyed())
      window.webContents.send(channels.command, 'window.blur');
  };
  window.on('blur', leavingWindow);
  window.on('enter-full-screen', () =>
    window.webContents.send(channels.command, 'window.enteredFullscreen'),
  );
  window.on('leave-full-screen', () =>
    window.webContents.send(channels.command, 'window.leftFullscreen'),
  );
  window.on('minimize', leavingWindow);
  window.webContents.on('render-process-gone', () => {
    transfers.closed(ownerId);
    interrupted = true;
    registration.allowClose = true;
  });
  window.on('close', (event) => {
    if (transfers.bootstrap(ownerId)) return;
    if (!registration.allowClose && !window.webContents.isDestroyed()) {
      event.preventDefault();
      window.webContents.send(channels.command, 'window.requestClose');
    }
  });
  const ownerId = window.webContents.id;
  window.on('focus', () => watcher.refresh(ownerId));
  window.on('closed', () => {
    uploads.get(ownerId)?.abort();
    transfers.closed(ownerId);
    registrations.delete(ownerId);
    files.releaseOwner(ownerId);
    watcher.releaseOwner(ownerId);
    folders.releaseOwner(ownerId);
    search.cancel(ownerId);
    diagrams.release(ownerId);
    images.release(ownerId);
    if (!registrations.size) diagrams.close();
  });
  if (bind)
    bind({
      id: ownerId,
      show: () => {
        window.show();
        window.focus();
      },
      destroy: () => {
        if (!window.isDestroyed()) window.destroy();
      },
    });
  else window.once('ready-to-show', () => window.show());
  await window.loadURL(registration.url);
}

void app
  .whenReady()
  .then(async () => {
    spellingReady = prepareSpelling(session.defaultSession, dictionaryReady);
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    session.defaultSession.setPermissionCheckHandler(() => false);
    registerProtocol();
    const userData = app.getPath('userData');

    preferences = new Preferences(path.join(userData, 'config.json5'));
    themeFolder = new ThemeFolder(path.join(userData, 'themes'), (list) =>
      broadcastSettings(channels.themesChanged, list),
    );
    app.once('will-quit', () => themeFolder.close());
    backups = new BackupStore(path.join(userData, 'backups'));
    files = new FileService(undefined, backups);
    recovery = new RecoveryStore(userData, (id, owner) => files.grant(id, owner));
    transfers = new TabTransfer(files, recovery, createWindow, (source, target, document) => {
      images.release(source, document.id);
      watcher.release(source, document.id);
      if (document.path) watcher.track(target, document.id, document.path);
    });
    try {
      await recovery.initialize();
    } catch {
      interrupted = true;
      recoveryWarning = tr('无法初始化恢复目录，请检查权限并及时手动保存。');
    }
    const state = new AppStateFile(path.join(userData, 'state.json'), undefined, {
      path: path.join(userData, 'session', 'recent.json'),
      decode: decodeLegacyRecentFiles,
    });
    recent = new RecentFiles(state);
    folders = new FolderService(
      createDirectoryReader(
        app.isPackaged
          ? path.join(process.resourcesPath, 'native', 'windows-directory.exe')
          : path.join(__dirname, '../native/windows-directory.exe'),
      ),
    );
    const helper = process.platform === 'win32' ? 'windows-directory.exe' : 'posix-move';
    search = new FolderSearch(
      folders,
      files,
      path.join(
        app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..'),
        'native',
        process.platform === 'win32' ? 'rg.exe' : 'rg',
      ),
    );
    const journal = new PathJournal(userData, backups, recovery, recent);
    try {
      await journal.resume();
    } catch {
      recoveryWarning = tr('上次移动未能完成历史迁移，已保留记录，请检查用户数据目录。');
    }
    const helperPath = app.isPackaged
      ? path.join(process.resourcesPath, 'native', helper)
      : path.join(__dirname, '../native', helper);
    paths = new PathCommands({
      files,
      folders,
      journal,
      recent,
      windows: registrations,
      helper: helperPath,
      open: openGrantedFile,
      track: (owner, id, file) => {
        images.release(owner, id);
        watcher.track(owner, id, file);
      },
    });
    diagrams = new DiagramRenderer();
    const imageSession = session.fromPartition('myeditor-images', { cache: false });
    imageSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    imageSession.setPermissionCheckHandler(() => false);
    images = new ImageLoader(
      (id, owner) => files.getMetadata(id, owner),
      imageNetwork(imageSession),
    );
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const resource = diagrams.resource;
      if (!resource || details.webContentsId !== resource.window.webContents.id) {
        callback({ cancel: false });
        return;
      }
      try {
        const target = new URL(details.url),
          origin = new URL(resource.url);
        const allowed =
          origin.protocol === 'myeditor:'
            ? target.protocol === origin.protocol &&
              target.hostname === 'diagram' &&
              target.pathname.startsWith(`/w/${resource.token}/`)
            : target.hostname === origin.hostname &&
              target.port === origin.port &&
              [origin.protocol, origin.protocol === 'https:' ? 'wss:' : 'ws:'].includes(
                target.protocol,
              );
        callback({ cancel: !allowed });
      } catch {
        callback({ cancel: true });
      }
    });
    registerIpc(helperPath);
    editorSettings = await preferences.editor().catch(() => editorDefaults);
    setLocale(editorSettings.locale);
    installMenu(await preferences.shortcuts().catch(() => ({})));
    initialized = true;
    await createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void createWindow();
    });
  })
  .catch((error: unknown) => {
    dialog.showErrorBox(
      tr('Typilex 启动失败'),
      error instanceof Error ? error.message : tr('未知错误'),
    );
    app.exit(1);
  });

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
let finishing = false;
app.on('will-quit', (event) => {
  if (!recovery || interrupted || finishing) return;
  event.preventDefault();
  finishing = true;
  void recovery
    .finish()
    .catch(() => undefined)
    .finally(() => app.quit());
});
