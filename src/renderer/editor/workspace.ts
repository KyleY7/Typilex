import { tr, setLocale } from '../../shared/i18n';
import { DraftSampler } from './draft-sampler';
import {
  selectedImage,
  imagePixels,
  localImages,
  replaceImageSource,
  type SourceImage,
} from './images/commands';
import type { ImageMenuState } from '../ui/ImageMenu';
import { htmlMarkup, markdownMarkup } from '../../shared/markdown/image-markup';
import { editorDefaults, type EditorSettings } from '../../shared/editor-settings';
import { editingDefaults, preferenceChanges } from './preferences';
import { keyOf, type Shortcuts } from '../../shared/shortcuts';
import { steadyCaret } from './steady-caret';
import { loadModes, modeExtensions, writingModes, type Mode, type Modes } from './writing-modes';
import type {
  PathAction,
  PathNotice,
  PathPrompt,
  PathTarget,
  PathCommand,
} from '../../shared/path-actions';
import type { IncomingTab } from '../../shared/transfer';
import { captureEditor, scrollAnchor, restoreEditor } from './session-snapshot';
import type { EditorSnapshot, RecoveredDocument, RecoveryList } from '../../shared/recovery';
import { Compartment, EditorSelection, EditorState, type Extension } from '@codemirror/state';
import { defaultAutosave, type AutosaveSettings } from '../../shared/autosave';
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  keymap,
  placeholder,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  isolateHistory,
  indentWithTab,
  redo,
  selectAll,
  cursorDocStart,
  cursorDocEnd,
  selectLine,
  undo,
} from '@codemirror/commands';
import type {
  AppCommand,
  Bootstrap,
  DesktopApi,
  DocumentMetadata,
  OpenedDocument,
  DroppedFiles,
  Result,
  SidebarPanel,
} from '../../shared/contracts';
import {
  defaultEnding,
  newlineEntries,
  newlineField,
  preserveNewlines,
  sameNewlines,
  restoreNewlines,
  setDefaultEnding,
} from './newlines';
import type { VersionPreview } from '../../shared/versions';
import { sourceHighlightStyle, sourceTheme } from './theme';
import { ensureSyntaxTree, syntaxTree, syntaxHighlighting } from '@codemirror/language';
import { syntaxOptions } from './syntax-options';
import { metadataFields, type DocumentMetadataFields } from '../../shared/markdown/metadata';
import {
  livePreview,
  previewState,
  setSourceMode,
  capturePreviewModeAnchor,
} from './live-preview/runtime';
import { codeEditing } from './code-editing';
import { inputAssist } from './input-assist';
import { tableCellNavigation } from './table-navigation';
import { tableTools } from './table-tools';
import { tablePaste, markPlainPaste } from './table-paste';
import { documentCopy } from './document-copy';
import { isPandoc, type ExportSettings, type ExportFormat } from '../../shared/export-contracts';
import { readSettings, remember } from '../export/settings';
import { paragraphActions, isParagraphCommand } from '../../shared/markdown/generation-options';
import { paragraphTransaction } from './paragraph-commands';
import { formatActions, isFormatCommand } from '../../shared/markdown/format-actions';
import { formatTransaction, clearInlineFormat } from './format-actions';
import { insertMath } from './math/view';
import type { Hit } from '../../shared/find';

export interface FindSession {
  id: string;
  revision: number;
  replace: boolean;
  from: number;
  to: number;
  query: string;
}
import { releaseImagePreviews } from './images/preview-cache';
import { imageDocument, setImageDocument } from './image-context';
import { measureEditorPhase } from './editor-timing';
import type { RecentFile } from '../../shared/recent-files';
import type {
  FolderRoot,
  FolderReference,
  FolderReadRequest,
  FolderListing,
} from '../../shared/folders';
import { OutlineModel } from './outline-model';
import { closedFileLimit } from '../../shared/contracts';

interface ClosedTab {
  index: number;
  path: string;
  diskVersion: string | null;
  state?: EditorState;
  scrollTop: number;
  scrollLeft: number;
}

export interface DocumentTab extends DocumentMetadata {
  pathGeneration?: number;
  viewport?: ReturnType<EditorView['scrollSnapshot']>;
  ownershipEpoch?: number;
  recovered?: boolean;
  anchor?: EditorSnapshot['scroll'];
  frontmatter?: DocumentMetadataFields;
  external?: ExternalChange;
  diskTask?: Promise<void>;
  diskPending?: boolean;
  missing?: boolean;
  requiresExplicitSave?: boolean;
  state: EditorState;
  savedState: EditorState;
  revision: number;
  savedRevision: number;
  saving: boolean;
  scrollTop: number;
  scrollLeft: number;
  warnings: string[];
  lastSave?: Promise<boolean>;
}

export interface WorkspaceNotice {
  kind: 'error' | 'info';
  message: string;
  conflictId?: string;
}

export interface DocumentTabSnapshot extends DocumentMetadata {
  moving?: boolean;
  title?: string;
  copyImagesTo?: string;
  external?: ExternalChange;
  requiresExplicitSave: boolean;
  revision: number;
  savedRevision: number;
  saving: boolean;
  dirty: boolean;
}

interface ExternalChange {
  version: string | null;
  deferred: boolean;
}
export interface WorkspaceSnapshot {
  uploadProgress?: string;
  zoom: number;
  fullscreen: boolean;
  pinned: boolean;
  find?: FindSession;
  modes: Modes;
  pathPrompt?: PathPrompt;
  treeVersion: number;
  recovery?: RecoveryList;
  conflictOpen: boolean;
  autosave: AutosaveSettings;
  autosaveOpen: boolean;
  exportOpen: boolean;
  themeOpen: boolean;
  shortcutsOpen: boolean;
  preferencesOpen: boolean;
  aboutOpen: boolean;
  versionsOpen: boolean;
  sidebarPanel: SidebarPanel;
  sidebarVisible: boolean;
  folderRoot: FolderRoot | null;
  quickOpen: boolean;
  recentFiles: readonly RecentFile[];
  recentError: string | null;
  bootstrap: Bootstrap | null;
  /** UI metadata only. CodeMirror state and source text never enter React snapshots. */
  tabs: readonly DocumentTabSnapshot[];
  activeId: string | null;
  notice: WorkspaceNotice | null;
  ready: boolean;
  closing: boolean;
  cursorLine: number;
  cursorColumn: number;
  sourceMode: boolean;
}

const dirtyCache = new WeakMap<
  DocumentTab,
  { state: EditorState; savedState: EditorState; dirty: boolean }
>();
export function isDirty(tab: DocumentTab): boolean {
  if (tab.missing || tab.recovered) return true;
  const cached = dirtyCache.get(tab);
  if (
    cached &&
    cached.state.doc === tab.state.doc &&
    cached.state.field(newlineField) === tab.state.field(newlineField) &&
    cached.savedState.doc === tab.savedState.doc &&
    cached.savedState.field(newlineField) === tab.savedState.field(newlineField)
  )
    return cached.dirty;
  const dirty = !tab.state.doc.eq(tab.savedState.doc) || !sameNewlines(tab.state, tab.savedState);
  dirtyCache.set(tab, { state: tab.state, savedState: tab.savedState, dirty });
  return dirty;
}

/** React owns the shell; this controller owns the one live CodeMirror view. */
export class WorkspaceController {
  measureAppearance = () => {
    this.view?.requestMeasure();
  };
  private zoom = 100;
  private fullscreen = false;
  private pinned = false;
  setZoom = (value: number) => {
    if (!Number.isFinite(value) || this.disposed || (this.active && this.composingTab(this.active)))
      return;
    this.zoom = Math.max(60, Math.min(200, Math.round(value / 10) * 10));
    this.publish();
    this.view?.requestMeasure();
  };
  private modes = loadModes();
  private copier = documentCopy(
    (state) => state.field(previewState).composing,
    (message) => this.report(message),
  );
  private modeConfig = modeExtensions(this.modes);
  toggleMode = (key: Mode) => {
    if (
      this.closing ||
      this.versionsOpen ||
      this.conflictOpen ||
      this.autosaveOpen ||
      this.quickOpen ||
      this.recovery ||
      this.pathPrompt ||
      this.moving.has(this.activeId ?? '') ||
      (this.active && this.composingTab(this.active))
    )
      return;
    this.modes = { ...this.modes, [key]: !this.modes[key] };
    if (key !== 'readOnly') {
      try {
        localStorage.setItem('typilex.' + key, String(this.modes[key]));
      } catch {
        /* Session only. */
      }
    }
    if (key !== 'toolbar' && key !== 'statusbar') {
      this.modeConfig = modeExtensions(this.modes);
      this.view?.dispatch({ effects: writingModes.reconfigure(this.modeConfig) });
    }
    this.publish();
    this.view?.focus();
  };
  readonly outline = new OutlineModel((view) => view.state.field(previewState).composing);
  private sidebarPanel: SidebarPanel = 'documents';
  private sidebarVisible = (() => {
    try {
      return localStorage.getItem('typilex.sidebarVisible') !== 'false';
    } catch {
      return true;
    }
  })();
  private tabs: DocumentTab[] = [];
  private closedTabs = new Map<string, ClosedTab>();
  private reopenQueue: Promise<void> = Promise.resolve();
  private activeId: string | null = null;
  private bootstrapData: Bootstrap | null = null;
  private notice: WorkspaceNotice | null = null;
  private ready = false;
  private closing = false;
  private moving = new Set<string>();
  private view: EditorView | null = null;
  private editorParent: HTMLElement | null = null;
  private subscribers = new Set<() => void>();
  private documentLoads = new Set<Promise<unknown>>();
  private unsubscribeCommands: (() => void) | null = null;
  private unsubscribeDrop: (() => void) | null = null;
  private disposed = false;
  private quickOpen = false;
  private find?: FindSession;
  closeFind = () => {
    this.find = undefined;
    this.publish();
    this.view?.focus();
  };
  selectHit(session: FindSession, revision: number, hit: Hit) {
    const tab = this.active,
      view = this.view;
    if (
      !view ||
      session !== this.find ||
      !tab ||
      tab.id !== session.id ||
      tab.revision !== revision ||
      this.composingTab(tab) ||
      this.moving.has(tab.id)
    )
      return false;
    view.dispatch({ selection: EditorSelection.range(hit.from, hit.to), scrollIntoView: true });
    return true;
  }
  replaceHits(session: FindSession, revision: number, hits: Hit[]) {
    const tab = this.active,
      view = this.view;
    if (
      !view ||
      session !== this.find ||
      !tab ||
      tab.id !== session.id ||
      tab.revision !== revision ||
      this.composingTab(tab) ||
      this.moving.has(tab.id) ||
      this.closing ||
      this.modes.readOnly ||
      !hits.length ||
      this.versionsOpen ||
      this.conflictOpen ||
      this.recovery ||
      this.pathPrompt ||
      this.quickOpen
    )
      return false;
    const first = hits[0];
    view.dispatch({
      changes: hits,
      selection: EditorSelection.cursor(first.from + first.insert.length),
      annotations: isolateHistory.of('full'),
      userEvent: 'input.replace',
      scrollIntoView: true,
    });
    this.publish();
    return tab.revision;
  }
  private recovery?: RecoveryList;
  private drafts: DraftSampler;
  private versionsOpen = false;
  private unsubscribeDisk?: () => void;
  private unsubscribePaths?: () => void;
  private pathPrompt?: PathPrompt;
  private treeVersion = 0;
  private pathBusy = false;
  private diskTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private get conflictOpen() {
    const tab = this.active;
    return !!(
      tab?.external &&
      !tab.external.deferred &&
      !this.closing &&
      !this.quickOpen &&
      !this.recovery &&
      !this.pathPrompt &&
      !this.versionsOpen &&
      !this.autosaveOpen &&
      !tab.state.field(previewState).composing
    );
  }
  private autosaveOpen = false;
  private exportOpen = false;
  private themeOpen = false;
  private shortcutsOpen = false;
  private preferencesOpen = false;
  private aboutOpen = false;
  private unsubscribeEditor?: () => void;
  private editorSettings = editorDefaults;
  private editorTimer?: ReturnType<typeof setTimeout>;
  private applyEditor = (next: EditorSettings) => {
    clearTimeout(this.editorTimer);
    if (this.disposed || !this.bootstrapData) return;
    if (this.active && this.composingTab(this.active)) {
      this.editorTimer = setTimeout(() => this.applyEditor(next), 120);
      return;
    }
    const previous = this.editorSettings;
    this.editorSettings = next;
    setLocale(next.locale);
    this.bootstrapData = { ...this.bootstrapData, editor: next };
    if (previous.sidebar !== next.sidebar) {
      this.sidebarPanel = next.sidebar;
      this.rememberSidebar(true);
    }
    for (const tab of this.tabs) {
      const effects = preferenceChanges(tab.state, previous, next);
      if (previous.locale !== next.locale)
        effects.push(this.language.reconfigure(this.languageControls()));
      if (!effects.length) continue;
      if (tab === this.active && this.view) this.view.dispatch({ effects });
      else tab.state = tab.state.update({ effects }).state;
    }
    if (previous.locale !== next.locale && this.view && this.active) {
      const focus = this.view.hasFocus;
      const top = this.view.scrollDOM.scrollTop;
      this.view.setState(this.active.state);
      this.view.scrollDOM.scrollTop = top;
      if (focus) this.view.focus();
    }
    this.publish();
  };
  private unsubscribeShortcuts?: () => void;
  private changedKeys = new Map<string, AppCommand | null>();
  private applyShortcuts = (settings: Shortcuts) => {
    if (this.disposed || !this.bootstrapData) return;
    this.bootstrapData = { ...this.bootstrapData, shortcuts: settings };
    this.changedKeys.clear();
    for (const row of settings.rows)
      if (row.key !== row.original && row.original) this.changedKeys.set(row.original, null);
    for (const row of settings.rows)
      if (row.key !== row.original && row.key) this.changedKeys.set(row.key, row.id);
    if (settings.warning) this.report(settings.warning);
    else this.publish();
  };
  interceptShortcut = (event: KeyboardEvent) => {
    if (
      !this.changedKeys.size ||
      event.defaultPrevented ||
      event.isComposing ||
      this.disposed ||
      this.closing
    )
      return;
    const target = event.target;
    if (target instanceof Element && target.closest('input,textarea,select,dialog')) return;
    const key = keyOf(event, this.bootstrapData?.platform === 'darwin');
    const command = this.changedKeys.get(key);
    if (command === undefined) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (command && !(this.active && this.composingTab(this.active))) void this.run(command);
  };
  closeTheme = () => {
    this.preferencesOpen = false;
    this.aboutOpen = false;
    this.shortcutsOpen = false;
    this.themeOpen = false;
    this.publish();
  };
  private exporting = false;
  private autosave: AutosaveSettings = defaultAutosave;
  private unsubscribeAutosave: (() => void) | undefined;
  private autosaveTimer: ReturnType<typeof setInterval> | undefined;
  private pendingAutosaves = new Map<DocumentTab, ReturnType<typeof setTimeout>>();
  private recentFiles: RecentFile[] = [];
  private recentError: string | null = null;
  private quickOpenRequest = 0;
  private folderRoot: FolderRoot | null = null;
  private openingFolder = false;
  private metadataTimer: ReturnType<typeof setTimeout> | undefined;
  private frontmatterTimers = new Map<DocumentTab, ReturnType<typeof setTimeout>>();
  private snapshotValue: WorkspaceSnapshot = this.makeSnapshot();

  constructor(private readonly desktop: DesktopApi) {
    this.drafts = new DraftSampler(desktop, (message) => this.report(message));
  }

  subscribe = (listener: () => void): (() => void) => {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  };

  getSnapshot = (): WorkspaceSnapshot => this.snapshotValue;

  documentForCount(id: string, revision: number) {
    const tab = this.active;
    return tab?.id === id && tab.revision === revision ? tab.state.doc : null;
  }
  private uploadProgress?: string;
  private async uploadImages(single?: SourceImage) {
    const tab = this.active,
      view = this.view;
    if (!tab || !view || this.uploadProgress || this.modes.readOnly || this.launchBlocked()) return;
    const { revision, path, state } = tab;
    const items = single ? [single] : localImages(state);
    if (!items.length) {
      this.report(tr('没有可上传的本地图片。'), 'info');
      return;
    }
    this.uploadProgress = '0 / ' + items.length;
    this.notice = null;
    this.publish();
    const off = this.desktop.onUploadProgress((done, total) => {
      this.uploadProgress = done + ' / ' + total;
      this.publish();
    });
    try {
      const result = this.take(
        await this.desktop.uploadImages(
          tab.id,
          items.map((i) => i.image.source),
        ),
      );
      if (!result || this.disposed) return;
      if (result.cancelled) {
        this.report(tr('已取消上传，未更改引用。服务端可能已保存收到的图片。'), 'info');
        return;
      }
      if (
        this.active !== tab ||
        this.view !== view ||
        tab.revision !== revision ||
        tab.path !== path ||
        this.modes.readOnly ||
        this.launchBlocked()
      ) {
        this.report(tr('文档已变化，未替换图片引用。'));
        return;
      }
      const changes = items.flatMap((item, i) =>
        result.urls[i] ? [replaceImageSource(state, item, result.urls[i]!)] : [],
      );
      if (changes.length) {
        view.dispatch({ changes, annotations: isolateHistory.of('full') });
        if (
          document.activeElement === document.body ||
          document.activeElement?.closest('.writing-menu')
        )
          view.focus();
      }
      this.report(
        tr('已替换 ') + changes.length + tr(' 处图片引用。') + result.errors.slice(0, 3).join('；'),
        result.errors.length ? 'error' : 'info',
      );
    } finally {
      off();
      this.uploadProgress = undefined;
      if (!this.disposed) this.publish();
    }
  }
  imageMenu(node: HTMLElement, x: number, y: number): ImageMenuState | undefined {
    const view = this.view,
      tab = this.active;
    if (!view || !tab || this.launchBlocked()) return;
    const selection = selectedImage(view, node);
    if (!selection) return;
    const { image, from, to, html } = selection;
    const { revision, path } = tab;
    const current = () =>
      this.view === view &&
      this.active === tab &&
      tab.revision === revision &&
      tab.path === path &&
      !this.disposed &&
      !this.launchBlocked();
    const replace = (insert: string) => {
      if (!current() || this.modes.readOnly) {
        this.report(tr('文档已变化，未替换图片引用。') + insert);
        return;
      }
      view.dispatch({ changes: { from, to, insert }, annotations: isolateHistory.of('full') });
      view.focus();
    };
    const img = node.querySelector('img');
    return {
      x,
      y,
      html,
      local: !/^(?:https?:|data:)/i.test(image.source),
      editable: !this.modes.readOnly,
      loaded: !!img?.naturalWidth,
      perform: async (action) => {
        if (!current()) {
          this.report(tr('文档已变化，请重新选择图片。'));
          return;
        }
        try {
          if (action === 'reload') {
            view.dispatch({ effects: setImageDocument.of({ id: tab.id, path }) });
            return;
          }
          if (this.modes.readOnly && action !== 'copy' && action !== 'reveal') return;
          if (action === 'upload') return await this.uploadImages(selection);
          if (action === 'convert')
            return replace(html ? markdownMarkup(image) : htmlMarkup(image));
          if (action === 'remove') return replace('');
          if (typeof action === 'number') {
            if (img)
              replace(
                htmlMarkup({
                  ...image,
                  width: Math.min(4096, Math.max(1, Math.round(img.naturalWidth * action))),
                }),
              );
            return;
          }
          const result = this.take(
            await this.desktop.imageAction({
              action,
              id: tab.id,
              source: image.source,
              ...(action === 'copy' ? { png: await imagePixels(node) } : {}),
            }),
          );
          if (result) {
            if (result.source === null) return replace('');
            const next = { ...image, source: result.source };
            replace(html ? htmlMarkup(next) : markdownMarkup(next));
          }
        } catch (error) {
          this.report(String(error));
        }
      },
    };
  }

  private makeSnapshot(): WorkspaceSnapshot {
    const active = this.tabs.find((tab) => tab.id === this.activeId);
    const position = active?.state.selection.main.head ?? 0;
    const line = active?.state.doc.lineAt(position);
    return {
      sidebarPanel: this.sidebarPanel,
      sidebarVisible: this.sidebarVisible,
      uploadProgress: this.uploadProgress,
      modes: this.modes,
      zoom: this.zoom,
      fullscreen: this.fullscreen,
      pinned: this.pinned,
      find: this.find,
      pathPrompt: this.pathPrompt,
      treeVersion: this.treeVersion,
      folderRoot: this.folderRoot,
      quickOpen: this.quickOpen,
      recovery: this.recovery,
      versionsOpen: this.versionsOpen,
      conflictOpen: this.conflictOpen,
      autosave: this.autosave,
      autosaveOpen: this.autosaveOpen,
      exportOpen: this.exportOpen,
      themeOpen: this.themeOpen,
      shortcutsOpen: this.shortcutsOpen,
      preferencesOpen: this.preferencesOpen,
      aboutOpen: this.aboutOpen,
      recentFiles: this.recentFiles,
      recentError: this.recentError,
      bootstrap: this.bootstrapData,
      tabs: this.tabs.map((tab) => ({
        id: tab.id,
        path: tab.path,
        name: tab.path ? tab.name : tr('未命名'),
        title:
          tab.frontmatter?.summary.title?.trim().replace(/\s+/gu, ' ').slice(0, 512) || undefined,
        copyImagesTo: tab.frontmatter?.summary.copyImagesTo?.trim() || undefined,
        encoding: tab.encoding,
        bom: tab.bom,
        defaultLineEnding: tab.defaultLineEnding,
        diskVersion: tab.diskVersion,
        revision: tab.revision,
        savedRevision: tab.savedRevision,
        requiresExplicitSave: !!tab.requiresExplicitSave,
        external: tab.external,
        saving: tab.saving,
        moving: this.moving.has(tab.id),
        dirty: isDirty(tab),
      })),
      activeId: this.activeId,
      notice: this.notice,
      ready: this.ready,
      closing: this.closing,
      cursorLine: line?.number ?? 1,
      cursorColumn: line ? position - line.from + 1 : 1,
      sourceMode: active?.state.field(previewState).sourceMode ?? false,
    };
  }

  private publish(): void {
    if (this.metadataTimer !== undefined) clearTimeout(this.metadataTimer);
    this.metadataTimer = undefined;
    this.snapshotValue = this.makeSnapshot();
    for (const listener of this.subscribers) listener();
  }

  private schedulePublish(): void {
    if (this.metadataTimer !== undefined || this.disposed) return;
    this.metadataTimer = setTimeout(() => {
      this.metadataTimer = undefined;
      if (!this.disposed) this.publish();
    }, 32);
  }

  private report(message: string, kind: WorkspaceNotice['kind'] = 'error'): void {
    this.notice = { kind, message };
    this.publish();
  }

  dismissNotice = (): void => {
    this.notice = null;
    this.publish();
  };

  private take<T>(result: Result<T>): T | undefined {
    if (result.ok) return result.value;
    this.report(result.error.message);
    return undefined;
  }

  private acceptFiles(result: DroppedFiles) {
    if (result.folder) {
      this.folderRoot = result.folder;
      this.sidebarPanel = 'files';
      this.rememberSidebar(true);
      this.publish();
    }
    for (const document of result.documents) this.addDocument(document);
    if (result.warnings.length) this.report(result.warnings.join('；'), 'info');
  }
  private launchRequested = false;
  private launchRunning = false;
  private launchTimer?: ReturnType<typeof setTimeout>;
  private launchBlocked() {
    return (
      this.closing ||
      this.recovery ||
      this.quickOpen ||
      this.versionsOpen ||
      this.autosaveOpen ||
      this.conflictOpen ||
      this.exportOpen ||
      this.themeOpen ||
      this.shortcutsOpen ||
      this.preferencesOpen ||
      this.pathPrompt ||
      this.moving.size ||
      (this.active && this.composingTab(this.active))
    );
  }
  private requestLaunch() {
    this.launchRequested = true;
    if (!this.ready || this.disposed || this.launchRunning || this.launchTimer) return;
    if (this.launchBlocked()) {
      this.launchTimer = setTimeout(() => {
        this.launchTimer = undefined;
        this.requestLaunch();
      }, 120);
      return;
    }
    this.launchRunning = true;
    const operation = this.drainLaunches().catch((error) => this.report(String(error)));
    this.documentLoads.add(operation);
    void operation.finally(() => {
      this.documentLoads.delete(operation);
      this.launchRunning = false;
      if (this.launchRequested) this.requestLaunch();
    });
  }
  private async drainLaunches() {
    do {
      this.launchRequested = false;
      const result = await this.desktop.takeLaunch();
      if (this.disposed) return;
      if (result.ok && !result.value) break;
      const files = this.take(result);
      if (files) {
        while (!this.disposed && !this.closing && this.launchBlocked())
          await new Promise((resolve) => setTimeout(resolve, 100));
        if (this.disposed) return;
        this.acceptFiles(files);
      }
    } while (!this.disposed && !this.closing);
  }
  async initialize(): Promise<void> {
    try {
      this.unsubscribeCommands = this.desktop.onCommand((command) => {
        if (command === 'window.launch') this.requestLaunch();
        else if (this.bootstrapData) void this.run(command);
      });
      const bootstrap = this.take(await this.desktop.bootstrap());
      if (!bootstrap || this.disposed) return;
      const { incoming, ...settings } = bootstrap;
      this.bootstrapData = settings;
      this.editorSettings = settings.editor ?? editorDefaults;
      setLocale(this.editorSettings.locale);
      this.sidebarPanel = this.editorSettings.sidebar;
      this.unsubscribeEditor = this.desktop.onEditorSettings(this.applyEditor);
      if (settings.shortcuts) this.applyShortcuts(settings.shortcuts);
      this.unsubscribeShortcuts = this.desktop.onShortcuts(this.applyShortcuts);
      this.applyAutosave(bootstrap.autosave ?? defaultAutosave);
      this.unsubscribeAutosave = this.desktop.onAutosave(this.applyAutosave);
      this.unsubscribeDisk = this.desktop.onDiskHint(this.diskHint);
      this.unsubscribePaths = this.desktop.onPathsChanged(this.pathsChanged);
      this.unsubscribeDrop = this.desktop.onFileDrop((receive, point, imageOnly) => {
        if (
          !this.ready ||
          this.disposed ||
          this.closing ||
          this.recovery ||
          this.quickOpen ||
          this.versionsOpen ||
          this.autosaveOpen ||
          this.conflictOpen ||
          this.preferencesOpen ||
          this.themeOpen ||
          this.shortcutsOpen ||
          this.exportOpen ||
          this.pathPrompt ||
          this.view?.composing ||
          this.view?.compositionStarted ||
          this.active?.state.field(previewState).composing
        )
          return;
        const tab = this.active,
          view = this.view;
        const editable = tab && view && !this.modes.readOnly && !this.moving.has(tab.id);
        if (imageOnly && !editable) {
          this.report(tr('请打开可编辑的文档。'));
          return;
        }
        const revision = tab?.revision,
          path = tab?.path,
          selection = view?.state.selection.main;
        const pos = point && view ? view.posAtCoords(point) : null;
        const operation = (async () => {
          // Sidebar metadata is debounced. Resolve the destination from this exact edit.
          let copyTo: string | undefined;
          if (editable && view.state.facet(syntaxOptions).frontmatter && view.state.doc.length) {
            const state = view.state;
            const tree = ensureSyntaxTree(state, 1, 50);
            if (!tree && imageOnly) {
              this.report(tr('文档仍在解析，请稍后再试。'));
              return;
            }
            const first = tree?.topNode.firstChild;
            if (first?.name === 'Frontmatter' && first.from === 0)
              copyTo = metadataFields(state.doc, first).summary.copyImagesTo?.trim();
          }
          const result = this.take(await receive(editable ? tab.id : undefined, copyTo));
          if (!result || this.disposed) return;
          if (result.images?.length) {
            const insert = result.images.join('\n');
            if (
              !tab ||
              !view ||
              !selection ||
              this.active !== tab ||
              tab.revision !== revision ||
              tab.path !== path ||
              this.view !== view ||
              this.modes.readOnly ||
              this.composingTab(tab) ||
              this.closing ||
              this.moving.has(tab.id)
            ) {
              result.warnings.push(tr('文档已变化，图片未插入。') + insert);
            } else {
              const from = pos ?? selection.from;
              view.dispatch({
                changes: { from, to: pos ?? selection.to, insert },
                selection: { anchor: from + insert.length },
                annotations: isolateHistory.of('full'),
                userEvent: 'input.paste',
                scrollIntoView: true,
              });
              view.focus();
            }
          }
          this.acceptFiles(result);
        })().catch((error) => this.report(tr('拖放打开失败：') + String(error)));
        this.documentLoads.add(operation);
        void operation.finally(() => this.documentLoads.delete(operation));
      });
      if (incoming) {
        await this.receiveTab(incoming);
      } else {
        if (bootstrap.launchPending) {
          if (bootstrap.recovery?.items.length || bootstrap.recovery?.damaged)
            this.launchRequested = true;
          else await this.drainLaunches();
        }
        if (!this.tabs.length) await this.newDocument();
      }
      if (this.disposed) return;
      this.ready = true;
      if (!incoming && (bootstrap.recovery?.items.length || bootstrap.recovery?.damaged))
        this.recovery = bootstrap.recovery;
      if (bootstrap.recoveryWarning) this.report(bootstrap.recoveryWarning);
      if (bootstrap.recovery)
        this.drafts.start(() => {
          if (this.disposed || this.closing) return;
          for (const tab of this.tabs) {
            if (this.moving.has(tab.id) || tab.saving || tab.diskTask || this.composingTab(tab))
              continue;
            const dirty = isDirty(tab);
            const scroll =
              dirty && tab === this.active && this.view
                ? scrollAnchor(this.view)
                : (tab.anchor ?? { anchor: 0, offset: 0, left: 0 });
            this.drafts.sample(tab, dirty, scroll);
          }
        });
      if (bootstrap.autosaveWarning) this.report(bootstrap.autosaveWarning);
      if (this.launchRequested) this.requestLaunch();
      this.publish();
    } catch (error) {
      this.report(tr('启动失败：{0}', error instanceof Error ? error.message : String(error)));
    }
  }

  attachEditor = (parent: HTMLElement | null): void => {
    if (parent === this.editorParent) return;
    this.rememberScroll();
    this.outline.attach(null);
    this.view?.destroy();
    this.view = null;
    this.editorParent = parent;
    this.showActive();
  };

  private language = new Compartment();
  private languageControls() {
    return [
      placeholder(tr('从这一行开始，写下你的想法。')),
      EditorView.contentAttributes.of({ 'aria-label': tr('Markdown 源码编辑器') }),
    ];
  }
  private createState(document: OpenedDocument, snapshot?: EditorSnapshot): EditorState {
    const extensions: Extension[] = [
      EditorState.allowMultipleSelections.of(true),
      imageDocument.of({ id: document.id, path: document.path }),
      // A close operation must not race new edits after its save/discard decision.
      // Ordinary saves leave editing fully enabled.
      EditorState.changeFilter.of(
        () => !this.closing && !this.modes.readOnly && !this.moving.has(document.id),
      ),
      writingModes.of(this.modeConfig),
      EditorView.cspNonce.of(this.bootstrapData?.nonce ?? ''),
      history(),
      drawSelection(),
      this.bootstrapData?.platform === 'win32' ? steadyCaret : [],
      highlightActiveLine(),
      EditorView.lineWrapping,
      EditorView.domEventHandlers({
        keydown: (event, view) => {
          // Resolve shifted shortcuts before CM tries an unshifted command
          // when a keyboard layout reports lowercase letters with Shift.
          const mod =
            this.bootstrapData?.platform === 'darwin'
              ? event.metaKey && !event.ctrlKey
              : event.ctrlKey && !event.metaKey;
          if (
            !mod ||
            event.altKey ||
            !event.shiftKey ||
            !['z', 'k', 'm'].includes(event.key.toLowerCase()) ||
            event.isComposing ||
            view.composing ||
            view.compositionStarted ||
            view.state.field(previewState).composing
          )
            return false;
          if (event.key.toLowerCase() === 'z') {
            if (!this.modes.readOnly) redo(view);
          } else void this.run(event.key.toLowerCase() === 'k' ? 'format.fence' : 'format.math');
          return true;
        },
        scroll: () => {
          this.outline.scrolled();
          return false;
        },
      }),
      codeEditing((view) => view.state.field(previewState).composing),
      inputAssist((view) => view.state.field(previewState).composing),
      syntaxHighlighting(sourceHighlightStyle),
      livePreview(),
      editingDefaults(this.editorSettings),
      tableCellNavigation((state) => state.field(previewState).composing),
      tableTools((state) => state.field(previewState).composing),
      this.copier.extension,
      tablePaste(
        (state) => state.field(previewState).composing,
        (message) => this.report(message),
      ),
      preserveNewlines(snapshot?.newlines ?? document.newlines, document.defaultLineEnding),
      sourceTheme,
      this.language.of(this.languageControls()),
      keymap.of([
        {
          key: 'Mod-\\',
          run: () => {
            void this.run('editor.clearFormat');
            return true;
          },
        },
        {
          key: 'Mod-f',
          run: () => {
            void this.run('editor.find');
            return true;
          },
        },
        {
          key: 'Mod-h',
          run: () => {
            void this.run('editor.replace');
            return true;
          },
        },
        ...[...formatActions, ...paragraphActions].map(([command, , key]) => ({
          key,
          run: () => {
            void this.run(command);
            return true;
          },
        })),
        {
          key: 'Mod-n',
          run: () => {
            void this.run('file.new');
            return true;
          },
        },
        {
          key: 'Mod-o',
          run: () => {
            void this.run('file.open');
            return true;
          },
        },
        {
          key: 'Mod-s',
          run: () => {
            void this.run('file.save');
            return true;
          },
        },
        {
          key: 'Mod-Shift-s',
          run: () => {
            void this.run('file.saveAs');
            return true;
          },
        },
        {
          key: 'Mod-w',
          run: () => {
            void this.run('file.close');
            return true;
          },
        },
        // CM's default Shift+Z redo is macOS/Linux only; keep it on Windows too.
        { key: 'Mod-Shift-z', run: redo, preventDefault: true },
        {
          key: 'Mod-/',
          run: () => {
            void this.run('view.source');
            return true;
          },
        },
        ...historyKeymap,
        indentWithTab,
        ...defaultKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        const active = this.active;
        if (!active) return;
        active.state = update.state;
        const endingsChanged =
          update.startState.field(newlineField) !== update.state.field(newlineField) ||
          update.startState.field(defaultEnding) !== update.state.field(defaultEnding);
        if (endingsChanged) active.defaultLineEnding = update.state.field(defaultEnding);
        if (update.docChanged || endingsChanged) active.revision += 1;
        if (
          update.docChanged ||
          update.startState.facet(syntaxOptions).frontmatter !==
            update.state.facet(syntaxOptions).frontmatter ||
          update.startState.field(previewState).composing !==
            update.state.field(previewState).composing ||
          syntaxTree(update.state) !== syntaxTree(update.startState)
        )
          this.scheduleFrontmatter(active);
        this.outline.observe(update, active.id, active.revision);
        if (
          update.state.field(previewState).sourceMode !==
          update.startState.field(previewState).sourceMode
        )
          this.publish();
        else if (update.docChanged || endingsChanged || update.selectionSet) this.schedulePublish();
      }),
      EditorView.contentAttributes.of({
        'aria-multiline': 'true',
        spellcheck: 'false',
      }),
    ];
    const initial = snapshot
      ? restoreEditor(snapshot, extensions)
      : EditorState.create({
          doc: document.text,
          selection: EditorSelection.cursor(0),
          extensions,
        });
    const effects = preferenceChanges(initial, editorDefaults, this.editorSettings);
    return !snapshot && effects.length ? initial.update({ effects }).state : initial;
  }

  private scheduleFrontmatter(tab: DocumentTab): void {
    if (this.disposed) return;
    const pending = this.frontmatterTimers.get(tab);
    if (pending !== undefined) {
      clearTimeout(pending);
      this.frontmatterTimers.delete(tab);
    }
    if (tab.state.field(previewState).composing) return;
    const first = syntaxTree(tab.state).topNode.firstChild;
    if (!tab.frontmatter && first?.name !== 'Frontmatter') return;
    this.frontmatterTimers.set(
      tab,
      setTimeout(() => {
        this.frontmatterTimers.delete(tab);
        if (this.disposed || !this.tabs.includes(tab) || tab.state.field(previewState).composing)
          return;
        const state = tab.state,
          node = syntaxTree(state).topNode.firstChild;
        const previous = tab.frontmatter;
        if (
          state.facet(syntaxOptions).frontmatter &&
          node?.name === 'Frontmatter' &&
          node.from === 0
        ) {
          if (
            previous?.raw.length === node.to &&
            state.doc.sliceString(0, node.to) === previous.raw
          )
            return;
          tab.frontmatter = metadataFields(state.doc, node);
        } else tab.frontmatter = undefined;
        if (previous !== tab.frontmatter) this.publish();
      }, 120),
    );
  }

  private get active(): DocumentTab | undefined {
    return this.tabs.find((tab) => tab.id === this.activeId);
  }

  private rememberScroll(): void {
    const active = this.active;
    if (!active || !this.view) return;
    active.state = this.view.state;
    active.viewport = this.view.scrollSnapshot();
    active.anchor = scrollAnchor(this.view);
    active.scrollTop = this.view.scrollDOM.scrollTop;
    active.scrollLeft = this.view.scrollDOM.scrollLeft;
  }

  private showActive(): void {
    if (this.find?.id !== this.activeId) this.find = undefined;
    this.outline.attach(null);
    const active = this.active;
    if (!active || !this.editorParent) {
      this.view?.destroy();
      this.view = null;
      return;
    }
    if (writingModes.get(active.state) !== this.modeConfig)
      active.state = active.state.update({
        effects: writingModes.reconfigure(this.modeConfig),
      }).state;
    if (this.view) {
      const view = this.view;
      measureEditorPhase('view.switch', active.id, active.revision, () =>
        view.setState(active.state),
      );
    } else {
      const parent = this.editorParent;
      this.view = measureEditorPhase(
        'view.create',
        active.id,
        active.revision,
        () =>
          new EditorView({
            state: active.state,
            parent,
            dispatchTransactions: (transactions, editor) => {
              if (
                this.activeId &&
                this.moving.has(this.activeId) &&
                transactions.some((tr) => tr.docChanged || tr.selection)
              )
                return;
              editor.update(transactions);
            },
          }),
      );
    }
    const view = this.view;
    this.outline.attach(view, active.id, active.revision);
    if (active.viewport) {
      view.dispatch({ effects: active.viewport });
      view.focus();
      return;
    }
    view.scrollDOM.scrollTop = active.scrollTop;
    view.scrollDOM.scrollLeft = active.scrollLeft;
    view.requestMeasure({
      read: () => null,
      write: () => {
        if (this.view !== view || this.activeId !== active.id) return;
        view.scrollDOM.scrollTop = active.scrollTop;
        view.scrollDOM.scrollLeft = active.scrollLeft;
      },
    });
    view.focus();
  }

  activate = (id: string): void => {
    if (id === this.activeId || !this.tabs.some((tab) => tab.id === id)) return;
    this.rememberScroll();
    const previous = this.active;
    this.activeId = id;
    this.showActive();
    this.publish();
    if (previous && this.autosave.onSwitch) this.scheduleAutosave(previous);
  };

  private rememberSidebar(visible: boolean): void {
    this.sidebarVisible = visible;
    try {
      localStorage.setItem('typilex.sidebarVisible', String(visible));
    } catch {
      // The current window still works when profile storage is unavailable.
    }
  }

  private resizeSidebar(visible: boolean): void {
    if (visible === this.sidebarVisible) return;
    // Keep the same source position at the top when changing the wrap width.
    if (this.view) {
      const effects = capturePreviewModeAnchor(this.view);
      if (effects.length) this.view.dispatch({ effects });
    }
    this.rememberSidebar(visible);
  }

  toggleSidebar = (): void => {
    if (this.disposed || this.closing || (this.active && this.composingTab(this.active))) return;
    this.resizeSidebar(!this.sidebarVisible);
    this.publish();
  };

  setSidebar = (panel: SidebarPanel): void => {
    if (this.disposed || (this.sidebarPanel === panel && this.sidebarVisible)) return;
    this.resizeSidebar(true);
    this.sidebarPanel = panel;
    this.publish();
  };

  moveTab(id: string, index: number): void {
    if (
      this.closing ||
      this.disposed ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= this.tabs.length
    )
      return;
    const old = this.tabs.findIndex((tab) => tab.id === id);
    if (old < 0 || old === index) return;
    const [tab] = this.tabs.splice(old, 1);
    this.tabs.splice(index, 0, tab);
    this.publish();
  }

  private rememberClosed(tab: DocumentTab, index: number): void {
    if (!tab.path) return;
    this.closedTabs.set(tab.id, {
      index,
      path: tab.path,
      diskVersion: tab.diskVersion,
      scrollTop: tab.scrollTop,
      scrollLeft: tab.scrollLeft,
      // A deliberate discard must not be revivable through undo.
      state: !isDirty(tab) && !tab.state.field(previewState).composing ? tab.state : undefined,
    });
    if (this.closedTabs.size > closedFileLimit)
      this.closedTabs.delete(this.closedTabs.keys().next().value!);
    // Keep the newest states first. Older or oversized files still reopen from disk.
    let remaining = 2 * 1024 * 1024;
    for (const item of [...this.closedTabs.values()].reverse()) {
      const cost = item.state?.doc.length ?? 0;
      if (cost > remaining) delete item.state;
      else remaining -= cost;
    }
  }

  async reopenClosed(): Promise<void> {
    if (
      this.disposed ||
      this.closing ||
      this.quickOpen ||
      this.view?.composing ||
      this.view?.compositionStarted ||
      this.active?.state.field(previewState).composing
    )
      return;
    const operation = this.reopenQueue.then(async () => {
      if (this.disposed) return;
      const reopened = this.take(await this.desktop.reopenClosed());
      if (this.disposed || reopened === undefined) return;
      if (!reopened) {
        this.report(tr('没有可重新打开的文件。'), 'info');
        return;
      }
      const closed = this.closedTabs.get(reopened.previousId);
      this.closedTabs.delete(reopened.previousId);
      this.addDocument(reopened.document, closed);
    });
    this.reopenQueue = operation.catch(() => undefined);
    this.documentLoads.add(operation);
    try {
      await operation;
    } finally {
      this.documentLoads.delete(operation);
    }
  }

  private async receiveTab(incoming: IncomingTab) {
    const { snapshot, document, token } = incoming;
    const id = document.id;
    this.moving.add(id);
    try {
      this.addDocument(
        document,
        undefined,
        {
          document,
          snapshot,
          originalPath: document.path,
          defaultLineEnding: document.defaultLineEnding,
        },
        incoming,
      );
      const tab = this.active!;
      const restored = captureEditor(snapshot, tab.state, snapshot.scroll);
      const accepted = await this.desktop.acceptTab({
        token,
        snapshot: restored,
        dirty: isDirty(tab),
      });
      if (!accepted.ok) throw new Error(accepted.error.message);
      tab.ownershipEpoch = accepted.value;
      this.moving.delete(id);
      this.publish();
      requestAnimationFrame(() => {
        if (this.active === tab && !this.disposed) this.view?.focus();
      });
    } catch (error) {
      await this.desktop.rejectTab(token).catch(() => undefined);
      throw error;
    }
  }

  async detachTab(id: string): Promise<void> {
    const tab = this.tabs.find((t) => t.id === id);
    if (
      !tab ||
      !this.ready ||
      this.closing ||
      this.disposed ||
      this.moving.has(id) ||
      this.documentLoads.size ||
      this.quickOpen ||
      this.versionsOpen ||
      this.autosaveOpen ||
      this.recovery ||
      this.conflictOpen ||
      this.composingTab(tab)
    )
      return;
    if (tab.saving) {
      this.report(tr('请等待保存完成再移窗。'), 'info');
      return;
    }
    if (tab.diskTask) {
      await tab.diskTask;
      return this.detachTab(id);
    }
    if (this.active === tab) this.rememberScroll();
    this.moving.add(id);
    this.publish();
    try {
      await this.drafts.settle(tab);
      if (this.disposed || !this.tabs.includes(tab)) return;
      const snapshot = captureEditor(
        { id, revision: tab.revision, ownershipEpoch: tab.ownershipEpoch ?? 0 },
        tab.state,
        tab.anchor ?? { anchor: 0, offset: 0, left: 0 },
      );
      const dirty = isDirty(tab);
      if (dirty) this.drafts.recovered(tab);
      const result = await this.desktop.detachTab({
        snapshot,
        dirty,
        savedRevision: tab.savedRevision,
        missing: !!tab.missing,
        recovered: !!tab.recovered,
        external: tab.external,
        requiresExplicitSave: !!tab.requiresExplicitSave,
      });
      if (!result.ok) {
        this.take(result);
        return;
      }
      this.removeTab(tab, false);
    } catch (error) {
      this.report(tr('移窗失败 ') + String(error));
    } finally {
      this.moving.delete(id);
      if (this.active === tab) this.view?.focus();
      this.publish();
    }
  }

  private addDocument(
    document: OpenedDocument,
    closed?: ClosedTab,
    recovered?: RecoveredDocument,
    incoming?: IncomingTab,
  ): void {
    const existing = this.tabs.find(
      (tab) => tab.id === document.id || (document.path && tab.path === document.path),
    );
    if (existing) {
      this.activate(existing.id);
      return;
    }
    this.rememberScroll();
    const outgoing = this.active;
    const previous =
      closed?.state &&
      closed.path === document.path &&
      closed.diskVersion !== null &&
      closed.diskVersion === document.diskVersion
        ? closed
        : undefined;
    const state = measureEditorPhase('state.create', document.id, 0, () =>
      previous?.state
        ? previous.state.update({
            effects: setImageDocument.of({ id: document.id, path: document.path }),
          }).state
        : recovered
          ? this.createState(
              {
                ...document,
                defaultLineEnding:
                  recovered.snapshot.defaultLineEnding ?? recovered.defaultLineEnding,
              },
              recovered.snapshot,
            )
          : this.createState(document),
    );
    this.tabs.splice(closed?.index ?? this.tabs.length, 0, {
      id: document.id,
      path: document.path,
      name: document.name,
      encoding: document.encoding,
      bom: document.bom,
      defaultLineEnding: state.field(defaultEnding),
      diskVersion: document.diskVersion,
      warnings: [...document.warnings],
      state,
      savedState: recovered ? this.createState(document) : state,
      revision: recovered?.snapshot.revision ?? 0,
      ownershipEpoch: recovered?.snapshot.ownershipEpoch ?? 0,
      recovered: incoming?.recovered ?? !!recovered,
      missing: incoming?.missing,
      external: incoming?.external,
      requiresExplicitSave: incoming?.requiresExplicitSave ?? !!recovered,
      savedRevision: incoming?.savedRevision ?? (recovered ? -1 : 0),
      saving: false,
      scrollTop: previous?.scrollTop ?? 0,
      scrollLeft: previous?.scrollLeft ?? 0,
    });
    this.activeId = document.id;
    this.scheduleFrontmatter(this.active!);
    this.showActive();
    if (recovered) {
      if (!incoming || incoming.dirty) this.drafts.recovered(this.active!);
      const { anchor, offset, left } = recovered.snapshot.scroll;
      const active = this.active!;
      this.view?.requestMeasure({
        read: (view) => view.lineBlockAt(anchor).top + offset + view.documentPadding.top,
        write: (top, view) => {
          if (this.active === active && active.revision === recovered.snapshot.revision) {
            view.scrollDOM.scrollTop = active.scrollTop = top;
            view.scrollDOM.scrollLeft = active.scrollLeft = left;
          }
        },
      });
    }
    if (document.path && document.diskVersion) this.diskHint(document.id);
    if (outgoing && this.autosave.onSwitch) this.scheduleAutosave(outgoing);
    if (document.warnings.length)
      this.notice = { kind: 'info', message: document.warnings.join('；') };
    this.publish();
  }

  async newDocument(): Promise<void> {
    const operation = (async () => {
      const document = this.take(await this.desktop.newDocument());
      if (document && !this.disposed) this.addDocument(document);
    })();
    this.documentLoads.add(operation);
    try {
      await operation;
    } finally {
      this.documentLoads.delete(operation);
    }
  }

  async openDocuments(): Promise<void> {
    const operation = (async () => {
      const documents = this.take(await this.desktop.openDocuments());
      if (!documents || this.disposed) return;
      for (const document of documents) this.addDocument(document);
    })();
    this.documentLoads.add(operation);
    try {
      await operation;
    } finally {
      this.documentLoads.delete(operation);
    }
  }

  async showQuickOpen(): Promise<void> {
    if (
      this.closing ||
      this.disposed ||
      this.view?.composing ||
      this.active?.state.field(previewState).composing
    )
      return;
    const request = ++this.quickOpenRequest;
    this.quickOpen = true;
    this.recentError = null;
    this.publish();
    try {
      const result = await this.desktop.recentFiles();
      if (this.disposed || request !== this.quickOpenRequest) return;
      if (result.ok) this.recentFiles = result.value;
      else {
        this.recentFiles = [];
        this.recentError = result.error.message;
      }
      this.publish();
    } catch (error) {
      if (!this.disposed && request === this.quickOpenRequest) {
        this.recentError = tr(
          '最近文件读取失败：{0}',
          error instanceof Error ? error.message : String(error),
        );
        this.publish();
      }
    }
  }

  async openFolder(): Promise<void> {
    if (this.disposed || this.closing || this.openingFolder) return;
    this.openingFolder = true;
    const operation = (async () => {
      const root = this.take(await this.desktop.openFolder());
      if (root && !this.disposed) {
        this.folderRoot = root;
        if (this.sidebarPanel !== 'search') this.sidebarPanel = 'files';
        this.rememberSidebar(true);
        this.publish();
      }
    })();
    this.documentLoads.add(operation);
    try {
      await operation;
    } finally {
      this.openingFolder = false;
      this.documentLoads.delete(operation);
    }
  }

  private pathsChanged = (notice: PathNotice) => {
    if (this.disposed) return;
    if (
      notice.refresh &&
      notice.root !== undefined &&
      (!notice.root || notice.root.id === this.folderRoot?.id)
    ) {
      this.folderRoot = notice.root;
      this.treeVersion++;
    }
    for (const { metadata, removed } of notice.updates) {
      const tab = this.tabs.find((t) => t.id === metadata.id);
      if (!tab) continue;
      tab.pathGeneration = (tab.pathGeneration ?? 0) + 1;
      if (removed) {
        tab.missing = true;
        tab.requiresExplicitSave = true;
        tab.external = { version: null, deferred: false };
      } else {
        tab.path = metadata.path;
        tab.name = metadata.name;
        tab.diskVersion = metadata.diskVersion;
        const effect = setImageDocument.of({ id: tab.id, path: tab.path });
        if (this.active === tab && this.view) this.view.dispatch({ effects: effect });
        else tab.state = tab.state.update({ effects: effect }).state;
        this.diskHint(tab.id);
      }
    }
    if (notice.warning) this.report(notice.warning);
    this.publish();
  };

  async pathOperation(target: PathTarget, action?: PathAction) {
    if (
      this.closing ||
      this.disposed ||
      this.pathBusy ||
      this.pathPrompt ||
      this.quickOpen ||
      this.versionsOpen ||
      this.autosaveOpen ||
      this.recovery ||
      this.conflictOpen ||
      this.moving.size ||
      (this.active && this.composingTab(this.active))
    )
      return;
    if (!action) action = this.take(await this.desktop.pathMenu(target)) ?? undefined;
    if (!action || this.disposed || this.closing) return;
    if (action === 'rename' || action === 'newFile' || action === 'newFolder') {
      const name =
        'entry' in target
          ? target.entry.segments.at(-1)
          : this.tabs.find((t) => t.id === target.documentId)?.name;
      this.pathPrompt = {
        target,
        action,
        initial:
          action === 'rename'
            ? (name ?? '')
            : action === 'newFile'
              ? tr('未命名.md')
              : tr('新建文件夹'),
      };
      this.publish();
      return;
    }
    await this.performPath({ target, action });
  }
  cancelPath = () => {
    if (this.pathBusy) return;
    this.pathPrompt = undefined;
    this.publish();
  };
  async submitPath(name: string) {
    const prompt = this.pathPrompt;
    if (!prompt || this.pathBusy) return;
    const filename = prompt.action === 'newFile' && !name.includes('.') ? name + '.md' : name;
    const error = await this.performPath({
      target: prompt.target,
      action: prompt.action,
      name: filename,
    });
    if (!error) this.cancelPath();
    return error;
  }
  private async performPath(command: PathCommand) {
    if (this.pathBusy || this.disposed || this.closing) return tr('操作暂不可用。');
    this.pathBusy = true;
    const operation = this.desktop.pathAction(command);
    this.documentLoads.add(operation);
    try {
      const result = await operation;
      if (this.disposed) return;
      if (!result.ok) {
        if (!this.pathPrompt) this.report(result.error.message);
        return result.error.message;
      }
      if (result.value.created) this.addDocument(result.value.created);
      if (result.value.warning) this.report(result.value.warning);
    } catch (error) {
      const message = tr('操作失败 ') + String(error);
      if (!this.pathPrompt) this.report(message);
      return message;
    } finally {
      this.pathBusy = false;
      this.documentLoads.delete(operation);
    }
  }

  async readFolder(request: FolderReadRequest): Promise<FolderListing> {
    const result = await this.desktop.readFolder(request);
    if (!result.ok) throw Error(result.error.message);
    return result.value;
  }

  searchTabs(root: string) {
    const separator = this.bootstrapData?.platform === 'win32' ? '\\' : '/';
    const prefix = root.endsWith(separator) ? root : root + separator;
    return this.tabs
      .filter((t) => t.path?.startsWith(prefix))
      .map((t) => ({ id: t.id, revision: t.revision, text: t.state.doc.toString() }));
  }
  private searchTarget(root: string, file: string) {
    return (
      root.replace(this.bootstrapData?.platform === 'win32' ? /[\\/]$/ : /\/$/, '') +
      (this.bootstrapData?.platform === 'win32' ? '\\' + file.replaceAll('/', '\\') : '/' + file)
    );
  }
  async jumpToMatch(hit: import('../../shared/folder-search').SearchRow, current: () => boolean) {
    const root = this.folderRoot;
    if (
      !root ||
      !current() ||
      this.closing ||
      this.disposed ||
      (this.active && this.composingTab(this.active))
    )
      return;
    const path = this.searchTarget(root.path, hit.file);
    const existing = this.tabs.find((t) => t.path === path);
    if (existing) this.activate(existing.id);
    else if (!hit.tab)
      await this.openFolderDocument(
        { rootId: root.id, segments: hit.file.split('/') },
        false,
        current,
      );
    if (!current()) return;
    const tab = this.active,
      view = this.view;
    if (
      !view ||
      !tab ||
      tab.path !== path ||
      this.composingTab(tab) ||
      hit.line > tab.state.doc.lines ||
      (hit.tab ? tab.id !== hit.tab || tab.revision !== hit.revision : isDirty(tab))
    )
      throw Error(tr('文档已改变，请重新搜索。'));
    const line = tab.state.doc.line(hit.line);
    if (
      hit.to > line.length ||
      line.text.slice(Math.max(0, hit.from - 35), hit.from + 90) !== hit.excerpt
    )
      throw Error(tr('匹配行已改变，请重新搜索。'));
    view.dispatch({
      selection: EditorSelection.range(line.from + hit.from, line.from + hit.to),
      scrollIntoView: true,
    });
    view.focus();
  }
  async replaceFolderMatches(
    rootId: string,
    id: string,
    hits: import('../../shared/folder-search').SearchRow[],
    replacement: string,
    action: 'preview' | 'apply',
  ) {
    if (
      this.closing ||
      this.disposed ||
      this.modes.readOnly ||
      this.folderRoot?.id !== rootId ||
      this.versionsOpen ||
      this.conflictOpen ||
      this.recovery ||
      this.pathPrompt ||
      this.quickOpen
    )
      throw Error(tr('当前状态无法替换。'));
    const first = hits[0];
    if (!first.tab) {
      const result = await this.desktop.searchFolder({
        rootId,
        id,
        action,
        replacement,
        file: first.file,
      });
      if (!result.ok) throw Error(result.error.message);
      return;
    }
    const tab = this.tabs.find((t) => t.id === first.tab);
    if (
      !tab ||
      tab.path !== this.searchTarget(this.folderRoot.path, first.file) ||
      tab.revision !== first.revision ||
      tab.saving ||
      tab.diskTask ||
      tab.external ||
      this.moving.has(tab.id) ||
      this.composingTab(tab)
    )
      throw Error(tr('标签已改变或正忙，请重新搜索。'));
    if (hits.length * replacement.length > 16777216) throw Error(tr('替换内容过大。'));
    if (action === 'preview') return;
    if (writingModes.get(tab.state) !== this.modeConfig && tab !== this.active)
      tab.state = tab.state.update({ effects: writingModes.reconfigure(this.modeConfig) }).state;
    const changes = hits.map((hit) => {
      const start = tab.state.doc.line(hit.line).from;
      return { from: start + hit.from, to: start + hit.to, insert: replacement };
    });
    const transaction = tab.state.update({
      changes,
      annotations: isolateHistory.of('full'),
      userEvent: 'input.replace',
    });
    if (tab === this.active && this.view) this.view.dispatch(transaction);
    else {
      tab.state = transaction.state;
      if (transaction.docChanged) tab.revision++;
      this.scheduleFrontmatter(tab);
    }
    this.publish();
  }
  async openFolderDocument(
    reference: FolderReference,
    fromPicker = false,
    current = () => true,
  ): Promise<void> {
    if (this.disposed || this.closing) return;
    const operation = (async () => {
      const document = this.take(await this.desktop.openFolderDocument(reference));
      if (document && !this.disposed && current()) {
        if (fromPicker && this.quickOpen) this.hideQuickOpen();
        this.addDocument(document);
      } else if (document && !this.disposed && !this.tabs.some((t) => t.id === document.id)) {
        await this.desktop.releaseDocument(document.id);
      }
    })();
    this.documentLoads.add(operation);
    try {
      await operation;
    } catch (error) {
      this.report(tr('打开失败：{0}', error instanceof Error ? error.message : String(error)));
    } finally {
      this.documentLoads.delete(operation);
    }
  }

  hideQuickOpen = (): void => {
    this.quickOpenRequest++;
    this.quickOpen = false;
    this.publish();
    this.view?.focus();
  };

  async clearRecent(): Promise<void> {
    const request = ++this.quickOpenRequest;
    try {
      const result = await this.desktop.clearRecent();
      if (this.disposed || request !== this.quickOpenRequest) return;
      if (result.ok) {
        if (!result.value) return;
        this.closedTabs.clear();
        this.recentFiles = [];
        this.recentError = null;
        this.publish();
      } else {
        this.recentError = result.error.message;
        this.publish();
      }
    } catch (error) {
      if (!this.disposed && request === this.quickOpenRequest) {
        this.recentError = tr(
          '最近文件清空失败：{0}',
          error instanceof Error ? error.message : String(error),
        );
        this.publish();
      }
    }
  }

  async openRecent(id: string): Promise<void> {
    if (this.closing || this.disposed) return;
    const operation = (async () => {
      const document = this.take(await this.desktop.openRecent(id));
      if (document && !this.disposed) {
        this.hideQuickOpen();
        this.addDocument(document);
      }
    })();
    this.documentLoads.add(operation);
    try {
      await operation;
    } catch (error) {
      this.report(tr('打开失败：{0}', error instanceof Error ? error.message : String(error)));
    } finally {
      this.documentLoads.delete(operation);
    }
  }

  private diskHint = (id: string): void => {
    const tab = this.tabs.find((item) => item.id === id);
    if (!tab?.diskVersion || this.disposed) return;
    if (tab.diskTask) {
      tab.diskPending = true;
      return;
    }
    if (this.diskTimers.has(id)) return;
    this.diskTimers.set(
      id,
      setTimeout(() => {
        this.diskTimers.delete(id);
        if (this.disposed || !this.tabs.includes(tab)) return;
        if (
          this.closing ||
          this.versionsOpen ||
          this.autosaveOpen ||
          this.moving.has(tab.id) ||
          tab.saving ||
          this.composingTab(tab)
        ) {
          this.diskHint(id);
          return;
        }
        this.runDiskTask(tab);
      }, 180),
    );
  };

  private composingTab(tab: DocumentTab) {
    return (
      tab.state.field(previewState).composing ||
      (this.active === tab && (this.view?.composing || this.view?.compositionStarted))
    );
  }

  convertEndings(ending: 'LF' | 'CRLF') {
    const tab = this.active,
      view = this.view;
    if (
      !tab ||
      !view ||
      this.closing ||
      this.moving.has(tab.id) ||
      this.composingTab(tab) ||
      tab.saving ||
      view.state.readOnly
    )
      return;
    const entries = newlineEntries(tab.state);
    if (tab.defaultLineEnding !== ending || entries.some((e) => e.ending !== ending)) {
      view.dispatch({
        effects: [
          setDefaultEnding.of(ending),
          restoreNewlines.of(entries.map(({ offset }) => ({ offset, ending }))),
        ],
        annotations: isolateHistory.of('full'),
      });
    }
    view.focus();
  }

  async reopenEncoding(encoding: string) {
    const tab = this.active;
    if (!tab?.path || !tab.diskVersion) return;
    if (tab.diskTask) await tab.diskTask;
    if (
      tab !== this.active ||
      this.disposed ||
      this.closing ||
      this.moving.has(tab.id) ||
      this.composingTab(tab)
    )
      return;
    if (tab.saving || tab.external || isDirty(tab)) {
      this.report(tr('请先保存修改并处理磁盘冲突，再选择编码重新打开。'), 'info');
      this.view?.focus();
      return;
    }
    this.runDiskTask(tab, undefined, encoding);
    await tab.diskTask;
    if (tab === this.active) this.view?.focus();
  }

  private runDiskTask(tab: DocumentTab, action?: 'local' | 'disk', encoding?: string) {
    const baseline = tab.diskVersion;
    if (!baseline || this.disposed || !this.tabs.includes(tab)) return;
    if (tab.diskTask || tab.saving) {
      if (action && tab.diskTask) {
        const selected = tab.external;
        void tab.diskTask.then(() => {
          if (this.active === tab && selected === tab.external && this.conflictOpen)
            this.runDiskTask(tab, action);
        });
      } else this.diskHint(tab.id);
      return;
    }
    const revision = tab.revision;
    const request = { id: tab.id, baseline };
    const valid = () => !this.disposed && this.tabs.includes(tab) && tab.diskVersion === baseline;
    const refresh = async () => {
      const result = await this.desktop.checkDisk(request);
      if (!valid()) return;
      if (!result.ok) {
        if (result.error.code === 'STALE_DISK') tab.diskPending = true;
        else this.report(tab.name + ' · ' + result.error.message);
        return;
      }
      if (encoding && result.value.kind !== 'unchanged') {
        tab.diskPending = true;
        this.report(tr('文件已在磁盘上更改，请核对后再选择编码。'));
        return;
      }
      const status = encoding
        ? { kind: 'changed' as const, version: baseline, sameContents: false }
        : result.value;
      if (status.kind === 'unchanged') {
        if (tab.external || tab.missing) {
          tab.external = undefined;
          tab.missing = false;
          this.publish();
        }
        return;
      }
      if (this.closing || this.versionsOpen || this.autosaveOpen || this.composingTab(tab)) {
        tab.diskPending = true;
        return;
      }
      if (status.kind === 'missing') {
        if (!tab.missing) {
          tab.missing = true;
          tab.external = { version: null, deferred: false };
          this.publish();
        }
        return;
      }
      const dirty = isDirty(tab);
      if (encoding && (dirty || tab.revision !== revision || tab !== this.active)) return;
      const confirmed =
        action && tab.external?.version === status.version && tab.revision === revision;
      if (!status.sameContents && !confirmed && (dirty || action)) {
        if (tab.external?.version !== status.version || action) {
          tab.external = { version: status.version, deferred: false };
          this.publish();
        }
        return;
      }
      const incoming = await this.desktop.adoptDisk({
        ...request,
        version: status.version,
        ...(encoding ? { encoding } : {}),
      });
      if (!valid()) return;
      if (!incoming.ok) {
        if (incoming.error.code === 'STALE_DISK') tab.diskPending = true;
        else this.report(tab.name + ' · ' + incoming.error.message);
        return;
      }
      const disk = incoming.value;
      const retain =
        action === 'local' ||
        tab.revision !== revision ||
        this.composingTab(tab) ||
        this.closing ||
        this.versionsOpen;
      tab.diskVersion = disk.diskVersion;
      tab.missing = false;
      tab.external = undefined;
      if (this.notice?.conflictId === tab.id) this.notice = null;
      if (!status.sameContents) {
        const state = tab.state,
          selection = state.selection;
        const limit = (p: number) => Math.min(p, disk.text.length);
        const replacement = state.update({
          changes: { from: 0, to: state.doc.length, insert: disk.text },
          selection: EditorSelection.create(
            selection.ranges.map((r) => EditorSelection.range(limit(r.anchor), limit(r.head))),
            selection.mainIndex,
          ),
          effects: [restoreNewlines.of(disk.newlines), setDefaultEnding.of(disk.defaultLineEnding)],
          annotations: isolateHistory.of('full'),
          filter: false,
        });
        if (retain) {
          tab.savedState = replacement.state;
          tab.requiresExplicitSave = isDirty(tab);
          if (action !== 'local')
            this.report(
              tab.name +
                (encoding
                  ? tr(' 在重新打开期间有新输入，已保留当前内容。请核对后手动保存。')
                  : tr(' 在编辑期间发生外部修改，已保留当前内容。请核对后手动保存。')),
              'info',
            );
        } else {
          tab.encoding = disk.encoding;
          tab.defaultLineEnding = disk.defaultLineEnding;
          tab.bom = disk.bom;
          tab.requiresExplicitSave = false;
          if (this.active === tab && this.view) this.view.dispatch(replacement);
          else {
            tab.state = replacement.state;
            if (replacement.docChanged) tab.revision++;
            this.scheduleFrontmatter(tab);
          }
          tab.recovered = false;
          delete tab.viewport;
          delete tab.anchor;
          tab.savedState = tab.state;
          tab.savedRevision = tab.revision;
        }
      }
      if (disk.warnings.length) this.report(tab.name + ' · ' + disk.warnings.join('；'), 'info');
      else this.publish();
    };
    tab.diskTask = refresh()
      .catch((error) => {
        if (valid()) this.report(tr('检查磁盘文件失败 ') + String(error));
      })
      .finally(() => {
        delete tab.diskTask;
        if (tab.diskPending) {
          tab.diskPending = false;
          this.diskHint(tab.id);
        }
      });
  }

  resolveExternal = (choice: 'disk' | 'local' | 'later' | 'show' | 'saveAs'): void => {
    const tab = this.active;
    if (!tab?.external || this.disposed || this.closing) return;
    if (choice === 'show' || choice === 'later' || choice === 'saveAs') {
      tab.external = { ...tab.external, deferred: choice !== 'show' };
      this.publish();
      if (choice === 'saveAs') void this.saveTab(tab, 'saveAs');
      return;
    }
    if (!tab.external.version) return;
    this.runDiskTask(tab, choice);
  };

  private clearAutosaveTimers() {
    if (this.autosaveTimer !== undefined) clearInterval(this.autosaveTimer);
    this.autosaveTimer = undefined;
    for (const timer of this.pendingAutosaves.values()) clearTimeout(timer);
    this.pendingAutosaves.clear();
  }

  private applyAutosave = (settings: AutosaveSettings): void => {
    if (this.disposed) return;
    this.clearAutosaveTimers();
    this.autosave = settings;
    if (settings.mode === 'timer') {
      this.autosaveTimer = setInterval(() => {
        for (const tab of this.tabs) this.scheduleAutosave(tab);
      }, settings.intervalSeconds * 1000);
    }
    if (this.ready) this.publish();
  };

  windowBlur = (): void => {
    if (this.autosave.mode === 'blur') for (const tab of this.tabs) this.scheduleAutosave(tab);
  };

  private scheduleAutosave(tab: DocumentTab, delay = 0) {
    if (this.moving.has(tab.id)) return;
    if (
      this.disposed ||
      !this.ready ||
      this.closing ||
      this.versionsOpen ||
      this.autosaveOpen ||
      !tab.path ||
      tab.external ||
      tab.requiresExplicitSave ||
      this.pendingAutosaves.has(tab) ||
      !isDirty(tab)
    )
      return;
    // Leave the switch / blur handler first, so compositionend and tab painting can finish.
    const timer = setTimeout(() => {
      this.pendingAutosaves.delete(tab);
      if (this.moving.has(tab.id)) return;
      if (
        this.disposed ||
        this.closing ||
        !this.tabs.includes(tab) ||
        this.autosaveOpen ||
        this.versionsOpen ||
        !tab.path ||
        tab.external ||
        tab.requiresExplicitSave ||
        !isDirty(tab)
      )
        return;
      if (
        tab.saving ||
        tab.state.field(previewState).composing ||
        (tab === this.active && (this.view?.composing || this.view?.compositionStarted))
      ) {
        if (tab.saving || tab === this.active) this.scheduleAutosave(tab, 200);
        return;
      }
      void this.saveTab(tab, 'automatic');
    }, delay);
    this.pendingAutosaves.set(tab, timer);
  }

  async setAutosave(settings: AutosaveSettings): Promise<void> {
    const result = await this.desktop.setAutosave(settings);
    if (!result.ok) throw new Error(result.error.message);
    if (this.disposed) return;
    this.applyAutosave(result.value);
    this.closeAutosave();
  }

  closeExport = () => {
    this.exportOpen = false;
    this.publish();
  };
  async exportFile(settings: ExportSettings, overwrite = false) {
    const tab = this.active;
    if (!tab || this.composingTab(tab)) return;
    if (this.exporting) {
      this.report(tr('正在导出，请稍候。'), 'info');
      return;
    }
    this.exporting = true;
    try {
      const { id, name, state, revision, ownershipEpoch = 0 } = tab;
      const { format } = settings;
      let payload: string,
        count = 0;
      if (isPandoc(format)) payload = state.doc.toString();
      else {
        const appearance =
          format === 'plainHtml'
            ? 'plain'
            : document.documentElement.dataset.theme === 'dark'
              ? 'dark'
              : 'light';
        const { exportDocument } = await import('../export/document');
        const result = await exportDocument(id, name, state, appearance);
        payload = result.html;
        count = result.warnings.length;
      }
      if (this.disposed || this.closing || !this.tabs.includes(tab)) return;
      const result = this.take(
        await this.desktop.exportDocument({
          ...settings,
          id,
          revision,
          ownershipEpoch,
          payload,
          overwrite,
        }),
      );
      if (result && !result.canceled) {
        const saved = format === 'print' || remember(settings, true);
        this.report(
          (format === 'print' ? tr('已提交打印任务') : tr('已导出 ') + result.name) +
            (count ? '，' + count + tr(' 项资源使用替代文本。') : '') +
            (saved ? '' : tr(' 未能记住设置。')),
          'info',
        );
      }
    } catch (error) {
      this.report(tr('导出失败。') + String(error));
    } finally {
      this.exporting = false;
    }
  }
  closeAutosave = (): void => {
    this.autosaveOpen = false;
    this.publish();
  };

  private async saveTab(
    tab: DocumentTab,
    mode: 'save' | 'saveAs' | 'automatic' | 'copy' = 'save',
  ): Promise<boolean> {
    const saveAs = mode === 'saveAs',
      automatic = mode === 'automatic',
      copyOnly = mode === 'copy';
    if (tab.diskTask) await tab.diskTask;
    if (this.disposed || this.moving.has(tab.id) || !this.tabs.includes(tab)) return false;
    if (
      automatic &&
      (tab.requiresExplicitSave || tab.external || !isDirty(tab) || this.composingTab(tab))
    )
      return false;
    if (mode === 'save' && tab.external) {
      tab.external = { ...tab.external, deferred: false };
      this.publish();
      return false;
    }
    if (tab.lastSave) {
      const succeeded = await tab.lastSave;
      if (!succeeded) return false;
      if (!saveAs && !copyOnly && !isDirty(tab)) return true;
      return this.saveTab(tab, mode);
    }
    // End the current typing group before asynchronous I/O. A fast edit after
    // Ctrl+S must undo to the exact saved text even when the write is pending.
    if (!automatic && !copyOnly && isDirty(tab) && !this.composingTab(tab)) {
      const boundary = { annotations: isolateHistory.of('full') };
      if (this.active === tab && this.view) this.view.dispatch(boundary);
      else tab.state = tab.state.update(boundary).state;
    }
    const state = tab.state;
    const revision = tab.revision;
    const pathGeneration = tab.pathGeneration;
    tab.saving = true;
    this.publish();
    const save = (async (): Promise<boolean> => {
      try {
        const result = await this.desktop.saveDocument({
          ownershipEpoch: tab.ownershipEpoch ?? 0,
          id: tab.id,
          revision,
          text: state.doc.toString(),
          newlines: newlineEntries(state),
          defaultLineEnding: tab.defaultLineEnding,
          encoding: tab.encoding,
          bom: tab.bom,
          saveAs,
          ...(copyOnly ? { copyOnly: true } : {}),
          ...(automatic ? { automatic: true } : {}),
        });
        if (!result.ok && result.error.code === 'DISK_CONFLICT' && !copyOnly && !saveAs) {
          this.notice = { kind: 'error', message: result.error.message, conflictId: tab.id };
          this.publish();
          this.diskHint(tab.id);
          return false;
        }
        const saved = this.take(result);
        if (!saved || saved.cancelled) return false;
        if (
          saved.id !== tab.id ||
          saved.revision !== revision ||
          (saved.ownershipEpoch ?? 0) !== (tab.ownershipEpoch ?? 0) ||
          !this.tabs.includes(tab)
        ) {
          this.report(tr('保存回执与当前文档不符，已保留未保存状态。'));
          return false;
        }
        if (copyOnly) {
          this.report(
            [tr('副本已保存到 ') + saved.path, ...(saved.warnings ?? [])].join('；'),
            'info',
          );
          return true;
        }
        const previousPath = tab.path;
        // A path notice can arrive while the main process is clearing the saved draft.
        if (pathGeneration !== tab.pathGeneration && tab.missing) return false;
        if (pathGeneration === tab.pathGeneration || saved.path === previousPath) {
          tab.path = saved.path;
          tab.name = saved.name;
          tab.diskVersion = saved.diskVersion;
        }
        tab.encoding = saved.encoding;
        tab.bom = saved.bom;
        if (tab.revision === revision) tab.defaultLineEnding = saved.defaultLineEnding;
        tab.recovered = false;
        this.drafts.saved(tab, revision);
        tab.savedState = state;
        tab.external = undefined;
        tab.missing = false;
        tab.requiresExplicitSave = false;
        tab.savedRevision = revision;
        if (this.notice?.conflictId === tab.id) this.notice = null;
        if (saved.warnings?.length) this.report(saved.warnings.join('；'), 'info');
        if (previousPath !== tab.path) {
          const effect = setImageDocument.of({ id: tab.id, path: tab.path });
          if (this.active === tab && this.view) this.view.dispatch({ effects: effect });
          else tab.state = tab.state.update({ effects: effect }).state;
        }
        return true;
      } catch (error) {
        this.report(tr('保存失败：{0}', error instanceof Error ? error.message : String(error)));
        return false;
      }
    })().finally(() => {
      // Run after lastSave is assigned, including a bridge that throws synchronously.
      tab.saving = false;
      delete tab.lastSave;
      this.publish();
    });
    tab.lastSave = save;
    return save;
  }

  private async canClose(tab: DocumentTab): Promise<boolean> {
    if (tab.diskTask) await tab.diskTask;
    if (tab.lastSave && !(await tab.lastSave)) return false;
    if (!isDirty(tab)) return true;
    const choice = this.take(await this.desktop.confirmClose(tab.name));
    if (!choice || choice === 'cancel') return false;
    if (choice === 'discard') return true;
    if (!(await this.saveTab(tab))) return false;
    if (isDirty(tab)) {
      this.report(tr('保存期间文档又有修改，请保存最新内容后再关闭。'), 'info');
      return false;
    }
    return true;
  }

  private removeTab(tab: DocumentTab, remember: boolean) {
    const id = tab.id;
    const index = this.tabs.indexOf(tab);
    if (index < 0) return;
    if (this.activeId === id) this.rememberScroll();
    if (remember) this.rememberClosed(tab, index);
    this.tabs.splice(index, 1);
    if (this.notice?.conflictId === id) this.notice = null;
    releaseImagePreviews(id);
    clearTimeout(this.frontmatterTimers.get(tab));
    this.frontmatterTimers.delete(tab);
    clearTimeout(this.diskTimers.get(id));
    this.diskTimers.delete(id);
    clearTimeout(this.pendingAutosaves.get(tab));
    this.pendingAutosaves.delete(tab);
    this.outline.release(id);
    if (this.activeId === id) {
      this.activeId = this.tabs[Math.min(index, this.tabs.length - 1)]?.id ?? null;
      this.showActive();
    }
    this.publish();
  }
  async closeTab(id: string): Promise<void> {
    if (this.moving.has(id)) return;
    if (this.closing) return;
    const tab = this.tabs.find((candidate) => candidate.id === id);
    if (!tab) return;
    this.closing = true;
    this.publish();
    try {
      // A pending open might refer to this very document. Resolve it before revoking its ID.
      if (this.documentLoads.size) await Promise.all(this.documentLoads);
      if (!(await this.canClose(tab))) return;
      if (!(await this.drafts.closing(tab))) return;
      const result = await this.desktop.releaseDocument(id);
      if (!result.ok) {
        this.take(result);
        return;
      }
      this.removeTab(tab, true);
    } finally {
      this.closing = false;
      this.publish();
    }
  }

  async requestWindowClose(): Promise<void> {
    if (this.moving.size) {
      this.report(tr('请等待移窗完成。'), 'info');
      return;
    }
    if (this.closing) return;
    this.closing = true;
    this.publish();
    try {
      // A previously opened native file dialog may still be resolving.
      // Include its documents in this close decision instead of racing it.
      await Promise.all(this.documentLoads);
      for (const tab of [...this.tabs]) {
        if (!(await this.canClose(tab))) return;
      }
      for (const tab of this.tabs) if (!(await this.drafts.closing(tab))) return;
      this.take(await this.desktop.windowReadyToClose());
    } finally {
      this.closing = false;
      this.publish();
    }
  }

  closeRecovery = () => {
    this.recovery = undefined;
    this.publish();
  };
  resolvedDraft = (id: string, document?: RecoveredDocument) => {
    if (this.disposed || !this.recovery) return;
    if (document) this.addDocument(document.document, undefined, document);
    this.recovery = {
      ...this.recovery,
      items: this.recovery.items.filter((item) => item.id !== id),
    };
    if (!this.recovery.items.length) this.closeRecovery();
    else this.publish();
  };

  closeVersions = (): void => {
    this.versionsOpen = false;
    this.publish();
  };

  dialogDismissed(): void {
    // The native dialog keeps the editor inert until close() has returned.
    if (!this.disposed && !this.versionsOpen && !this.autosaveOpen && !this.conflictOpen)
      this.view?.focus();
  }

  restoreVersion(target: DocumentTabSnapshot, preview: VersionPreview): void {
    const tab = this.active,
      view = this.view;
    if (!this.versionsOpen || this.disposed || this.closing) return;
    if (this.modes.readOnly) {
      this.closeVersions();
      this.report(tr('请先退出只读模式。'), 'info');
      return;
    }
    if (
      !tab ||
      !view ||
      tab.id !== target.id ||
      tab.path !== target.path ||
      tab.revision !== target.revision ||
      tab.saving ||
      view.composing ||
      view.compositionStarted ||
      tab.state.field(previewState).composing
    ) {
      this.closeVersions();
      this.report(tr('文档状态已改变，请重新打开历史版本。'));
      return;
    }
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: preview.text },
      selection: { anchor: 0 },
      effects: restoreNewlines.of(preview.newlines),
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
    });
    tab.requiresExplicitSave = isDirty(tab);
    this.closeVersions();
  }

  run = async (command: AppCommand): Promise<void> => {
    if (this.disposed || this.closing) return;
    if (command === 'window.enteredFullscreen' || command === 'window.leftFullscreen') {
      this.fullscreen = command === 'window.enteredFullscreen';
      this.publish();
      return;
    }
    if (typeof document !== 'undefined' && document.activeElement?.closest('.find-panel input')) {
      if (command === 'editor.selectAll') {
        (document.activeElement as HTMLInputElement).select();
        return;
      }
      if (command === 'editor.undo' || command === 'editor.redo') {
        document.execCommand(command === 'editor.undo' ? 'undo' : 'redo');
        return;
      }
      if (
        isParagraphCommand(command) ||
        isFormatCommand(command) ||
        command === 'editor.clearFormat'
      )
        return;
    }
    if (this.pathPrompt) {
      if (command === 'window.requestClose') this.cancelPath();
      return;
    }
    if (this.recovery) return;
    if (
      this.activeId &&
      this.moving.has(this.activeId) &&
      !['file.open', 'file.new', 'window.blur', 'window.requestClose'].includes(command)
    )
      return;
    if (this.conflictOpen) {
      if (command === 'window.requestClose' || command === 'file.close')
        this.resolveExternal('later');
      return;
    }
    if (this.themeOpen || this.shortcutsOpen || this.preferencesOpen) {
      if (command === 'window.requestClose' || command === 'file.close') this.closeTheme();
      return;
    }
    if (this.exportOpen) {
      if (command === 'window.requestClose' || command === 'file.close') this.closeExport();
      return;
    }
    if (this.autosaveOpen) {
      if (command === 'window.requestClose' || command === 'file.close') this.closeAutosave();
      return;
    }
    if (this.versionsOpen) {
      if (command === 'window.requestClose' || command === 'file.close') this.closeVersions();
      return;
    }
    try {
      switch (command) {
        case 'window.blur':
          this.windowBlur();
          break;
        case 'file.recovery': {
          if (
            this.quickOpen ||
            this.documentLoads.size ||
            (this.active && this.composingTab(this.active))
          )
            return;
          const list = this.take(await this.desktop.listDrafts());
          if (list) {
            this.recovery = list;
            this.publish();
          }
          break;
        }
        case 'file.autosave':
          if (
            this.quickOpen ||
            this.documentLoads.size ||
            this.view?.composing ||
            this.view?.compositionStarted ||
            this.active?.state.field(previewState).composing
          )
            break;
          this.autosaveOpen = true;
          this.publish();
          break;
        case 'file.versions':
          if (!this.active?.path) {
            this.report(tr('请先保存文档，再查看历史版本。'), 'info');
            break;
          }
          if (
            this.quickOpen ||
            this.active.saving ||
            this.documentLoads.size ||
            this.view?.composing ||
            this.view?.compositionStarted ||
            this.active.state.field(previewState).composing
          )
            break;
          this.versionsOpen = true;
          this.publish();
          break;
        case 'file.rename':
        case 'file.move':
        case 'file.reveal':
        case 'file.copyPath':
          if (!this.active?.path) {
            this.report(tr('请先保存文档。'), 'info');
            return;
          }
          await this.pathOperation({ documentId: this.active.id }, command.slice(5) as PathAction);
          break;
        case 'file.detach':
          if (this.activeId) await this.detachTab(this.activeId);
          break;
        case 'file.new':
          await this.newDocument();
          break;
        case 'file.open':
          await this.openDocuments();
          break;
        case 'file.openFolder':
          await this.openFolder();
          break;
        case 'file.quickOpen':
          await this.showQuickOpen();
          break;
        case 'file.reopenClosed':
          await this.reopenClosed();
          break;
        case 'file.save':
          if (this.active) await this.saveTab(this.active);
          break;
        case 'file.saveAs':
          if (this.active) await this.saveTab(this.active, 'saveAs');
          break;
        case 'file.upload':
          await this.uploadImages();
          break;
        case 'file.export':
          if (this.active && !this.quickOpen && !this.composingTab(this.active)) {
            this.exportOpen = true;
            this.publish();
          }
          break;
        case 'file.lastExport':
        case 'file.overwriteExport':
          await this.exportFile(readSettings(), command === 'file.overwriteExport');
          break;
        case 'file.html':
        case 'file.pdf':
        case 'file.png':
        case 'file.print':
        case 'file.plainHtml': {
          await this.exportFile(readSettings(command.slice(5) as ExportFormat));
          break;
        }
        case 'file.saveCopy':
          if (this.active) await this.saveTab(this.active, 'copy');
          break;
        case 'file.close':
          if (this.active) await this.closeTab(this.active.id);
          break;
        case 'window.requestClose':
          await this.requestWindowClose();
          break;
        case 'editor.undo':
          if (this.view && !this.modes.readOnly) undo(this.view);
          break;
        case 'editor.redo':
          if (this.view && !this.modes.readOnly) redo(this.view);
          break;
        case 'editor.selectAll':
          if (this.view) selectAll(this.view);
          break;
        case 'editor.toggleCopy':
          this.report(this.copier.toggle(), 'info');
          break;
        case 'editor.copyMarkdown':
        case 'editor.copyHtml':
        case 'editor.copyRich':
          if (this.view)
            this.copier.copy(
              this.view,
              command === 'editor.copyRich'
                ? 'copyRich'
                : command === 'editor.copyHtml'
                  ? 'copyHtml'
                  : 'copyMarkdown',
            );
          break;
        case 'editor.pastePlain':
          if (this.view) markPlainPaste(this.view);
          break;
        case 'editor.selectLine':
        case 'editor.selectWord':
        case 'editor.start':
        case 'editor.end': {
          const view = this.view;
          if (!view || !this.active || this.composingTab(this.active)) break;
          if (command === 'editor.selectWord') {
            const word = view.state.wordAt(view.state.selection.main.head);
            if (word) view.dispatch({ selection: word, scrollIntoView: true });
          } else if (command === 'editor.selectLine') selectLine(view);
          else if (command === 'editor.start') cursorDocStart(view);
          else cursorDocEnd(view);
          view.focus();
          break;
        }
        case 'editor.clearFormat': {
          if (!this.active || !this.view || this.modes.readOnly || this.composingTab(this.active))
            break;
          const spec = clearInlineFormat(this.view.state);
          if (spec) this.view.dispatch(spec);
          this.view.focus();
          break;
        }
        case 'view.pin':
        case 'view.fullscreen': {
          const pin = command === 'view.pin';
          const result = this.take(await this.desktop.toggleWindow(pin ? 'pin' : 'fullscreen'));
          if (result !== undefined) {
            if (pin) this.pinned = result;
            else this.fullscreen = result;
            this.publish();
          }
          break;
        }
        case 'view.zoomIn':
          this.setZoom(this.zoom + 10);
          break;
        case 'view.zoomOut':
          this.setZoom(this.zoom - 10);
          break;
        case 'view.zoomReset':
          this.setZoom(100);
          break;
        case 'editor.find':
        case 'editor.replace': {
          const tab = this.active;
          if (!tab || this.quickOpen || this.composingTab(tab)) break;
          const { from, to } = tab.state.selection.main;
          const query = to - from <= 512 ? tab.state.sliceDoc(from, to) : '';
          this.find = {
            id: tab.id,
            revision: tab.revision,
            from,
            to,
            query: query.includes('\n') ? '' : query,
            replace: command === 'editor.replace',
          };
          this.publish();
          break;
        }
        case 'view.about':
        case 'view.preferences':
        case 'view.shortcuts':
        case 'view.appearance':
          if (!this.quickOpen && this.active && !this.composingTab(this.active)) {
            this.themeOpen = command === 'view.appearance';
            this.shortcutsOpen = command === 'view.shortcuts';
            this.aboutOpen = command === 'view.about';
            this.preferencesOpen = command === 'view.preferences' || this.aboutOpen;
            this.publish();
          }
          break;
        case 'view.readOnly':
        case 'view.focus':
        case 'view.typewriter':
        case 'view.spelling':
        case 'view.toolbar':
        case 'view.statusbar':
          this.toggleMode(command.slice(5) as Mode);
          break;
        case 'view.source':
          if (this.active) {
            const preview = this.active.state.field(previewState);
            const sourceMode = preview.pendingSourceMode ?? preview.sourceMode;
            if (this.view)
              this.view.dispatch({
                effects: [
                  ...(preview.composing ? [] : capturePreviewModeAnchor(this.view)),
                  setSourceMode.of(!sourceMode),
                ],
              });
            else {
              this.active.state = this.active.state.update({
                effects: setSourceMode.of(!sourceMode),
              }).state;
              this.publish();
            }
          }
          this.view?.focus();
          break;
        case 'view.outline':
        case 'view.files':
        case 'view.documents':
        case 'view.search':
          if (
            !this.quickOpen &&
            !this.view?.composing &&
            !this.view?.compositionStarted &&
            !this.active?.state.field(previewState).composing
          ) {
            this.setSidebar(
              {
                'view.files': 'files',
                'view.documents': 'documents',
                'view.search': 'search',
                'view.outline': 'outline',
              }[command] as SidebarPanel,
            );
            if (command === 'view.search')
              requestAnimationFrame(() => {
                if (!this.disposed && this.sidebarVisible && this.sidebarPanel === 'search')
                  this.editorParent?.ownerDocument
                    .querySelector<HTMLInputElement>('.search-query')
                    ?.focus();
              });
          }
          break;
        default:
          if (isFormatCommand(command)) {
            const view = this.view;
            if (
              !view ||
              !this.active ||
              this.modes.readOnly ||
              this.composingTab(this.active) ||
              !view.state.facet(EditorView.editable)
            )
              break;
            if (command === 'format.math') {
              insertMath(view);
              break;
            }
            const spec = formatTransaction(view.state, command);
            if (spec) {
              view.dispatch(spec);
              view.focus();
            } else this.report(tr('请先选择单个范围。'), 'info');
            break;
          }
          if (isParagraphCommand(command) && this.active && !this.modes.readOnly) {
            const tab = this.active;
            if (
              tab.state.field(previewState).composing ||
              this.view?.composing ||
              this.view?.compositionStarted ||
              (this.view && !this.view.state.facet(EditorView.editable))
            )
              break;
            const spec = paragraphTransaction(tab.state, command);
            if (spec === false) {
              this.report(tr('当前位置不支持此段落操作，请在正文、标题或列表中使用。'), 'info');
              break;
            }
            if (this.view) {
              this.view.dispatch(spec);
              this.view.focus();
            } else {
              const transaction = tab.state.update(spec);
              tab.state = transaction.state;
              if (transaction.docChanged) tab.revision++;
              this.scheduleFrontmatter(tab);
              this.publish();
            }
          }
      }
    } catch (error) {
      this.report(tr('操作失败：{0}', error instanceof Error ? error.message : String(error)));
    }
  };

  /** Handles shell focus; focused editor shortcuts are handled by its keymap. */
  handleGlobalKey = (event: KeyboardEvent): void => {
    if (this.pathPrompt) return;
    if (this.recovery || this.versionsOpen || this.autosaveOpen || this.conflictOpen) return;
    if (event.defaultPrevented || event.altKey || event.isComposing) return;
    if (event.key === 'F11') {
      event.preventDefault();
      void this.run('view.fullscreen');
      return;
    }
    const modifier = this.bootstrapData?.platform === 'darwin' ? event.metaKey : event.ctrlKey;
    if (!modifier) return;
    const key = event.key.toLowerCase();
    if (event.shiftKey && ['Equal', 'Minus', 'Digit0'].includes(event.code)) {
      event.preventDefault();
      void this.run(
        event.code === 'Equal'
          ? 'view.zoomIn'
          : event.code === 'Minus'
            ? 'view.zoomOut'
            : 'view.zoomReset',
      );
      return;
    }
    if (
      (key === 'f' || key === 'h') &&
      !event.shiftKey &&
      !this.view?.hasFocus &&
      !this.quickOpen
    ) {
      event.preventDefault();
      void this.run(key === 'f' ? 'editor.find' : 'editor.replace');
      return;
    }
    if (key === 'n' && event.shiftKey) {
      event.preventDefault();
      void this.run('file.detach');
      return;
    }
    if (key === 't' && event.shiftKey) {
      event.preventDefault();
      void this.run('file.reopenClosed');
      return;
    }
    if ((key === 'o' || key === 'f') && event.shiftKey) {
      event.preventDefault();
      void this.run(key === 'o' ? 'view.outline' : 'view.search');
      return;
    }
    if (key === 'p' && !event.shiftKey) {
      event.preventDefault();
      void this.run('file.quickOpen');
      return;
    }
    if (this.view?.hasFocus || this.quickOpen) return;
    const command: AppCommand | undefined =
      key === 'n'
        ? 'file.new'
        : key === 'o'
          ? 'file.open'
          : key === 's'
            ? event.shiftKey
              ? 'file.saveAs'
              : 'file.save'
            : key === 'w'
              ? 'file.close'
              : key === '/'
                ? 'view.source'
                : undefined;
    if (!command) return;
    event.preventDefault();
    void this.run(command);
  };

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.launchTimer);
    this.clearAutosaveTimers();
    this.drafts.stop();
    this.unsubscribeAutosave?.();
    this.unsubscribeDisk?.();
    this.unsubscribePaths?.();
    for (const timer of this.frontmatterTimers.values()) clearTimeout(timer);
    this.frontmatterTimers.clear();
    for (const timer of this.diskTimers.values()) clearTimeout(timer);
    this.diskTimers.clear();
    this.outline.dispose();
    for (const tab of this.tabs) releaseImagePreviews(tab.id);
    this.closedTabs.clear();
    if (this.metadataTimer !== undefined) clearTimeout(this.metadataTimer);
    this.metadataTimer = undefined;
    this.unsubscribeCommands?.();
    this.unsubscribeDrop?.();
    this.unsubscribeShortcuts?.();
    this.unsubscribeEditor?.();
    clearTimeout(this.editorTimer);
    this.view?.destroy();
    this.view = null;
    this.subscribers.clear();
  }
}
