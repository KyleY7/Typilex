import { tr } from '../shared/i18n';
import { contextBridge, ipcRenderer, webUtils, webFrame } from 'electron';
import { channels, type AppCommand, type DesktopApi } from '../shared/contracts';
import { diagramChannels } from '../shared/diagram-contracts';
import { diagramServiceApi } from './diagram';
import { cancelPreviewChannel, imageChannel } from '../shared/image-contracts';
import { folderChannels } from '../shared/folders';

import { pathChannels, type PathNotice } from '../shared/path-actions';
const api: DesktopApi = {
  async spellWords(words) {
    if (
      !Array.isArray(words) ||
      words.length > 128 ||
      !words.every((w) => typeof w === 'string' && w.length <= 64)
    )
      return null;
    if (!webFrame.isWordMisspelled('qzxvtsplng') && !webFrame.isWordMisspelled('xqqzzvvkk'))
      return null;
    const errors = words.map((w) => webFrame.isWordMisspelled(w));
    if (!errors.includes(true)) return errors;
    const result = await ipcRenderer.invoke(channels.unknownWords, words);
    return result.ok ? errors.map((wrong, i) => wrong && result.value[i]) : null;
  },
  spellingMenu(word, editable) {
    if (typeof word !== 'string' || word.length > 64 || !webFrame.isWordMisspelled(word))
      return Promise.resolve({ ok: true as const, value: null });
    const suggestions = webFrame
      .getWordSuggestions(word)
      .filter((s) => /^[\p{L}’' -]{1,80}$/u.test(s))
      .slice(0, 6);
    return ipcRenderer.invoke(channels.spellingMenu, { word, suggestions, editable });
  },
  pathMenu: (target) => ipcRenderer.invoke(pathChannels.menu, target),
  pathAction: (command) => ipcRenderer.invoke(pathChannels.perform, command),
  onPathsChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, notice: PathNotice) => listener(notice);
    ipcRenderer.on(pathChannels.changed, handler);
    return () => ipcRenderer.removeListener(pathChannels.changed, handler);
  },
  snapshotDraft: (value) => ipcRenderer.invoke(channels.snapshotDraft, value),
  clearDraft: (value) => ipcRenderer.invoke(channels.clearDraft, value),
  listDrafts: () => ipcRenderer.invoke(channels.listDrafts),
  previewDraft: (value) => ipcRenderer.invoke(channels.previewDraft, value),
  restoreDraft: (value) => ipcRenderer.invoke(channels.restoreDraft, value),
  discardDraft: (value) => ipcRenderer.invoke(channels.discardDraft, value),
  detachTab: (request) => ipcRenderer.invoke(channels.detachTab, request),
  acceptTab: (ack) => ipcRenderer.invoke(channels.acceptTab, ack),
  rejectTab: (token) => ipcRenderer.invoke(channels.rejectTab, token),
  checkDisk: (request) => ipcRenderer.invoke(channels.checkDisk, request),
  adoptDisk: (request) => ipcRenderer.invoke(channels.adoptDisk, request),
  onDiskHint(listener) {
    const handler = (_event: Electron.IpcRendererEvent, id: string) => listener(id);
    ipcRenderer.on(channels.diskHint, handler);
    return () => ipcRenderer.removeListener(channels.diskHint, handler);
  },
  setAutosave: (settings) => ipcRenderer.invoke(channels.setAutosave, settings),
  onAutosave(listener) {
    const handler = (
      _event: Electron.IpcRendererEvent,
      settings: import('../shared/autosave').AutosaveSettings,
    ) => listener(settings);
    ipcRenderer.on(channels.autosave, handler);
    return () => ipcRenderer.removeListener(channels.autosave, handler);
  },
  setWindowAppearance: (theme, color) =>
    ipcRenderer.invoke(channels.windowAppearance, { theme, color }),
  saveAppearance: (settings) => ipcRenderer.invoke(channels.saveAppearance, settings),
  saveShortcuts: (value) => ipcRenderer.invoke(channels.saveShortcuts, value),
  onShortcuts(listener) {
    const handler = (
      _event: Electron.IpcRendererEvent,
      value: import('../shared/shortcuts').Shortcuts,
    ) => listener(value);
    ipcRenderer.on(channels.shortcutsChanged, handler);
    return () => ipcRenderer.removeListener(channels.shortcutsChanged, handler);
  },
  saveEditor: (value) => ipcRenderer.invoke(channels.saveEditor, value),
  licenses: () => ipcRenderer.invoke(channels.licenses),
  uploadImages: (id, sources) => ipcRenderer.invoke(channels.uploadImages, { id, sources }),
  cancelUpload: () => ipcRenderer.invoke(channels.cancelUpload),
  detectUploader: () => ipcRenderer.invoke(channels.detectUploader),
  onUploadProgress(listener) {
    const handler = (_event: Electron.IpcRendererEvent, done: number, total: number) =>
      listener(done, total);
    ipcRenderer.on(channels.uploadProgress, handler);
    return () => ipcRenderer.removeListener(channels.uploadProgress, handler);
  },
  onEditorSettings(listener) {
    const handler = (
      _event: Electron.IpcRendererEvent,
      value: import('../shared/editor-settings').EditorSettings,
    ) => listener(value);
    ipcRenderer.on(channels.editorChanged, handler);
    return () => ipcRenderer.removeListener(channels.editorChanged, handler);
  },
  themeFolder: (open) => ipcRenderer.invoke(channels.themeFolder, open),
  onAppearance(listener) {
    const handler = (
      _event: Electron.IpcRendererEvent,
      value: import('../shared/appearance').AppearanceSettings,
    ) => listener(value);
    ipcRenderer.on(channels.appearanceChanged, handler);
    return () => ipcRenderer.removeListener(channels.appearanceChanged, handler);
  },
  onThemes(listener) {
    const handler = (
      _event: Electron.IpcRendererEvent,
      value: import('../shared/appearance').ThemeList,
    ) => listener(value);
    ipcRenderer.on(channels.themesChanged, handler);
    return () => ipcRenderer.removeListener(channels.themesChanged, handler);
  },
  toggleWindow: (option) => ipcRenderer.invoke(channels.toggleWindow, option),
  loadImage: (request) => ipcRenderer.invoke(imageChannel, request),
  cancelImagePreviews: (id) => ipcRenderer.invoke(cancelPreviewChannel, id),
  imageAction: (request) => ipcRenderer.invoke(channels.imageAction, request),
  renderDiagram: (source) => ipcRenderer.invoke(diagramChannels.render, source),
  bootstrap: () => ipcRenderer.invoke(channels.bootstrap),
  newDocument: () => ipcRenderer.invoke(channels.newDocument),
  openDocuments: () => ipcRenderer.invoke(channels.openDocuments),
  reopenClosed: () => ipcRenderer.invoke(channels.reopenClosed),
  listVersions: (id) => ipcRenderer.invoke(channels.listVersions, id),
  previewVersion: (request) => ipcRenderer.invoke(channels.previewVersion, request),
  onFileDrop(listener) {
    function over(event: DragEvent) {
      if (!event.isTrusted || !event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    }
    function drop(event: DragEvent) {
      if (!event.isTrusted || !event.dataTransfer?.files.length) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const paths = Array.from(event.dataTransfer.files, (file) =>
        webUtils.getPathForFile(file),
      ).filter(Boolean);
      if (!paths.length) return;
      const point =
        event.target instanceof Element && event.target.closest('.cm-editor')
          ? { x: event.clientX, y: event.clientY }
          : undefined;
      forward(
        paths,
        point,
        paths.every((p) => /\.(?:jpe?g|png|gif|webp|avif|bmp|ico|svg)$/i.test(p)),
      );
    }
    function paste(event: ClipboardEvent) {
      if (
        !event.isTrusted ||
        !(event.target instanceof Element) ||
        !event.target.closest('.cm-content') ||
        !event.clipboardData?.files.length
      )
        return;
      const files = Array.from(event.clipboardData.files);
      if (!files.every((file) => file.type.startsWith('image/'))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      forward(files, undefined, true);
    }
    function forward(
      sources: (string | File)[],
      point?: { x: number; y: number },
      imageOnly = false,
    ) {
      // Paths and clipboard bytes can only originate from this trusted event.
      let used = false;
      try {
        listener(
          async (id, hint) => {
            if (used)
              return Promise.resolve({
                ok: false,
                error: { code: 'DROP_EXPIRED', message: tr('拖放操作已结束。') },
              });
            used = true;
            if (
              sources.some((s) => typeof s !== 'string') &&
              (sources.length > 64 ||
                sources.some((s) => typeof s !== 'string' && s.size > 16 * 1024 * 1024) ||
                sources.reduce((n, s) => n + (typeof s === 'string' ? 0 : s.size), 0) >
                  64 * 1024 * 1024)
            )
              return {
                ok: false,
                error: { code: 'IMAGE_SIZE', message: tr('粘贴的图片过多或过大。') },
              };
            const paths = await Promise.all(
              sources.map(async (s) =>
                typeof s === 'string'
                  ? s
                  : webUtils.getPathForFile(s) || new Uint8Array(await s.arrayBuffer()),
              ),
            );
            return ipcRenderer.invoke(channels.dropFiles, { paths, id, hint });
          },
          point,
          imageOnly,
        );
      } finally {
        used = true;
      }
    }
    window.addEventListener('dragover', over, true);
    window.addEventListener('drop', drop, true);
    window.addEventListener('paste', paste, true);
    return () => {
      window.removeEventListener('dragover', over, true);
      window.removeEventListener('drop', drop, true);
      window.removeEventListener('paste', paste, true);
    };
  },
  openFolder: () => ipcRenderer.invoke(folderChannels.open),
  readFolder: (request) => ipcRenderer.invoke(folderChannels.read, request),
  searchFolder: (request) => ipcRenderer.invoke(channels.searchFolder, request),
  openFolderDocument: (reference) => ipcRenderer.invoke(folderChannels.openDocument, reference),
  recentFiles: () => ipcRenderer.invoke(channels.recentFiles),
  openRecent: (id) => ipcRenderer.invoke(channels.openRecent, id),
  clearRecent: () => ipcRenderer.invoke(channels.clearRecent),
  saveDocument: (request) => ipcRenderer.invoke(channels.saveDocument, request),
  releaseDocument: (id) => ipcRenderer.invoke(channels.releaseDocument, id),
  confirmClose: (name) => ipcRenderer.invoke(channels.confirmClose, name),
  windowReadyToClose: () => ipcRenderer.invoke(channels.windowReadyToClose),
  openExternal: (url) => ipcRenderer.invoke(channels.openExternal, url),
  writeClipboard: (text) => ipcRenderer.invoke(channels.writeClipboard, text),
  exportDocument: (request) => ipcRenderer.invoke(channels.exportDocument, request),
  onCommand(listener) {
    const handler = (_event: Electron.IpcRendererEvent, command: AppCommand): void => {
      listener(command);
    };
    ipcRenderer.on(channels.command, handler);
    return () => ipcRenderer.removeListener(channels.command, handler);
  },
  takeLaunch: () => ipcRenderer.invoke(channels.takeLaunch),
};

if (process.argv.includes('--myeditor-diagram-service'))
  contextBridge.exposeInMainWorld('diagramService', Object.freeze(diagramServiceApi()));
else contextBridge.exposeInMainWorld('desktop', Object.freeze(api));
