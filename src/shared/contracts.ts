import type {
  EditorSnapshot,
  RevisionKey,
  RecoveryItem,
  RecoveryList,
  RecoveryChoice,
  RecoveryPreview,
  RecoveredDocument,
} from './recovery';
export type LineEnding = 'LF' | 'CRLF' | 'CR';

export interface NewlineEntry {
  /** UTF-16 offset of the logical LF in the CodeMirror document. */
  offset: number;
  ending: LineEnding;
}

export interface DocumentMetadata {
  id: string;
  path: string | null;
  name: string;
  encoding: string;
  bom: boolean;
  defaultLineEnding: LineEnding;
  diskVersion: string | null;
}

export interface OpenedDocument extends DocumentMetadata {
  text: string;
  newlines: NewlineEntry[];
  warnings: string[];
}

export interface ReopenedDocument {
  previousId: string;
  document: OpenedDocument;
}
export const closedFileLimit = 12;
export interface DroppedFiles {
  images?: string[];
  documents: OpenedDocument[];
  folder: import('./folders').FolderRoot | null;
  warnings: string[];
}

export interface SaveRequest {
  ownershipEpoch?: number;
  id: string;
  revision: number;
  text: string;
  newlines: NewlineEntry[];
  defaultLineEnding: LineEnding;
  encoding: string;
  bom: boolean;
  saveAs: boolean;
  copyOnly?: boolean;
  automatic?: boolean;
}

export interface SavedDocument extends DocumentMetadata {
  ownershipEpoch?: number;
  revision: number;
  cancelled: boolean;
  warnings?: string[];
}

export interface AppError {
  code: string;
  message: string;
}
export interface LicenseArchive {
  rows: { name: string; version: string | null; license: string; hashes: string[] }[];
  texts: Record<string, string>;
  lockHash: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };
export type CloseChoice = 'save' | 'discard' | 'cancel';
export type AppCommand =
  | import('./markdown/format-actions').FormatCommand
  | import('./markdown/generation-options').ParagraphCommand
  | 'file.new'
  | 'file.open'
  | 'file.openFolder'
  | 'file.quickOpen'
  | 'file.reopenClosed'
  | 'file.save'
  | 'file.saveAs'
  | 'file.saveCopy'
  | 'file.html'
  | 'file.export'
  | 'file.upload'
  | 'file.lastExport'
  | 'file.overwriteExport'
  | 'file.pdf'
  | 'file.png'
  | 'file.print'
  | 'file.plainHtml'
  | 'file.versions'
  | 'file.recovery'
  | 'file.detach'
  | 'file.rename'
  | 'file.move'
  | 'file.reveal'
  | 'file.copyPath'
  | 'file.autosave'
  | 'file.close'
  | 'window.requestClose'
  | 'window.blur'
  | 'window.launch'
  | 'editor.undo'
  | 'editor.copyRich'
  | 'editor.copyMarkdown'
  | 'editor.copyHtml'
  | 'editor.toggleCopy'
  | 'editor.pastePlain'
  | 'editor.redo'
  | 'editor.selectAll'
  | 'editor.selectLine'
  | 'editor.selectWord'
  | 'editor.clearFormat'
  | 'editor.start'
  | 'editor.end'
  | 'view.zoomIn'
  | 'view.zoomOut'
  | 'view.zoomReset'
  | 'view.fullscreen'
  | 'view.pin'
  | 'window.enteredFullscreen'
  | 'window.leftFullscreen'
  | 'editor.find'
  | 'editor.replace'
  | 'view.source'
  | 'view.readOnly'
  | 'view.appearance'
  | 'view.shortcuts'
  | 'view.preferences'
  | 'view.about'
  | 'view.focus'
  | 'view.typewriter'
  | 'view.spelling'
  | 'view.toolbar'
  | 'view.statusbar'
  | 'view.documents'
  | 'view.files'
  | 'view.search'
  | 'view.outline';
export type SidebarPanel = 'documents' | 'files' | 'outline' | 'search';

export interface Bootstrap {
  shortcuts?: import('./shortcuts').Shortcuts;
  editor?: import('./editor-settings').EditorSettings;
  launchPending?: boolean;
  incoming?: import('./transfer').IncomingTab;
  recovery?: RecoveryList;
  recoveryWarning?: string;
  autosave?: import('./autosave').AutosaveSettings;
  autosaveWarning?: string;
  appearance?: import('./appearance').AppearanceSettings;
  platform: string;
  version: string;
  nonce: string;
  milestone: 'M0' | 'M1' | 'M2' | 'M3' | 'M4' | 'M5' | 'M6';
}

export interface DesktopApi {
  searchFolder(
    request: import('./folder-search').SearchRequest,
  ): Promise<Result<import('./folder-search').SearchPage>>;
  spellWords(words: string[]): Promise<boolean[] | null>;
  spellingMenu(
    word: string,
    editable: boolean,
  ): Promise<Result<{ replacement?: string; added?: boolean } | null>>;
  toggleWindow(option: 'fullscreen' | 'pin'): Promise<Result<boolean>>;
  pathMenu(
    target: import('./path-actions').PathTarget,
  ): Promise<Result<import('./path-actions').PathAction | null>>;
  pathAction(
    command: import('./path-actions').PathCommand,
  ): Promise<Result<import('./path-actions').PathResult>>;
  onPathsChanged(listener: (notice: import('./path-actions').PathNotice) => void): () => void;
  detachTab(request: import('./transfer').TransferRequest): Promise<Result<null>>;
  acceptTab(ack: import('./transfer').TransferAck): Promise<Result<number>>;
  rejectTab(token: string): Promise<Result<null>>;
  snapshotDraft(snapshot: EditorSnapshot): Promise<Result<RecoveryItem>>;
  clearDraft(key: RevisionKey): Promise<Result<boolean>>;
  listDrafts(): Promise<Result<RecoveryList>>;
  previewDraft(choice: RecoveryChoice): Promise<Result<RecoveryPreview>>;
  restoreDraft(choice: RecoveryChoice): Promise<Result<RecoveredDocument>>;
  discardDraft(choice: RecoveryChoice): Promise<Result<null>>;
  onDiskHint(listener: (id: string) => void): () => void;
  checkDisk(
    request: import('./disk-change').DiskRequest,
  ): Promise<Result<import('./disk-change').DiskStatus>>;
  adoptDisk(request: import('./disk-change').AdoptDiskRequest): Promise<Result<OpenedDocument>>;
  setAutosave(
    settings: import('./autosave').AutosaveSettings,
  ): Promise<Result<import('./autosave').AutosaveSettings>>;
  onAutosave(listener: (settings: import('./autosave').AutosaveSettings) => void): () => void;
  setWindowAppearance(theme: 'light' | 'dark', color?: string): Promise<Result<null>>;
  saveAppearance(settings: import('./appearance').AppearanceSettings): Promise<Result<null>>;
  onAppearance(listener: (settings: import('./appearance').AppearanceSettings) => void): () => void;
  themeFolder(open: boolean): Promise<Result<import('./appearance').ThemeList>>;
  onThemes(listener: (list: import('./appearance').ThemeList) => void): () => void;
  cancelImagePreviews(id: string): Promise<Result<null>>;
  loadImage(
    request: import('./image-contracts').ImageRequest & { preview: true; known?: string },
  ): Promise<Result<import('./image-contracts').ImagePreview>>;
  loadImage(
    request: import('./image-contracts').ImageRequest,
  ): Promise<Result<import('./image-contracts').ImageResource>>;
  renderDiagram(source: string): Promise<Result<import('./markdown/diagram-render').DiagramResult>>;
  bootstrap(): Promise<Result<Bootstrap>>;
  saveShortcuts(value: import('./shortcuts').Bindings): Promise<Result<null>>;
  saveEditor(value: import('./editor-settings').EditorSettings): Promise<Result<null>>;
  licenses(): Promise<Result<LicenseArchive>>;
  uploadImages(
    id: string,
    sources: string[],
  ): Promise<Result<import('./image-contracts').UploadResult>>;
  detectUploader(): Promise<Result<{ live: boolean; names: string[] }>>;
  cancelUpload(): Promise<Result<null>>;
  onUploadProgress(listener: (done: number, total: number) => void): () => void;
  imageAction(
    request: import('./image-contracts').ImageAction,
  ): Promise<Result<{ source: string | null } | null>>;
  onEditorSettings(
    listener: (value: import('./editor-settings').EditorSettings) => void,
  ): () => void;
  onShortcuts(listener: (value: import('./shortcuts').Shortcuts) => void): () => void;
  takeLaunch(): Promise<Result<DroppedFiles | null>>;
  newDocument(): Promise<Result<OpenedDocument>>;
  openDocuments(): Promise<Result<OpenedDocument[]>>;
  reopenClosed(): Promise<Result<ReopenedDocument | null>>;
  listVersions(id: string): Promise<Result<import('./versions').VersionList>>;
  previewVersion(
    request: import('./versions').VersionRequest,
  ): Promise<Result<import('./versions').VersionPreview>>;
  onFileDrop(
    listener: (
      receive: (id?: string, hint?: string) => Promise<Result<DroppedFiles>>,
      point?: { x: number; y: number },
      imageOnly?: boolean,
    ) => void,
  ): () => void;
  openFolder(): Promise<Result<import('./folders').FolderRoot | null>>;
  readFolder(
    request: import('./folders').FolderReadRequest,
  ): Promise<Result<import('./folders').FolderListing>>;
  openFolderDocument(
    reference: import('./folders').FolderReference,
  ): Promise<Result<OpenedDocument>>;
  recentFiles(): Promise<Result<import('./recent-files').RecentFile[]>>;
  openRecent(id: string): Promise<Result<OpenedDocument>>;
  clearRecent(): Promise<Result<boolean>>;
  saveDocument(request: SaveRequest): Promise<Result<SavedDocument>>;
  releaseDocument(id: string): Promise<Result<null>>;
  confirmClose(name: string): Promise<Result<CloseChoice>>;
  windowReadyToClose(): Promise<Result<null>>;
  openExternal(url: string): Promise<Result<null>>;
  writeClipboard(text: string): Promise<Result<null>>;
  exportDocument(
    request: import('./export-contracts').ExportRequest,
  ): Promise<Result<import('./export-contracts').ExportResult>>;
  onCommand(listener: (command: AppCommand) => void): () => void;
}

export const channels = {
  detachTab: 'tabs:detach',
  acceptTab: 'tabs:accept',
  rejectTab: 'tabs:reject',
  snapshotDraft: 'recovery:snapshotDraft',
  clearDraft: 'recovery:clearDraft',
  listDrafts: 'recovery:listDrafts',
  previewDraft: 'recovery:previewDraft',
  restoreDraft: 'recovery:restoreDraft',
  discardDraft: 'recovery:discardDraft',
  diskHint: 'files:diskHint',
  checkDisk: 'files:checkDisk',
  adoptDisk: 'files:adoptDisk',
  setAutosave: 'preferences:setAutosave',
  autosave: 'preferences:autosave',
  windowAppearance: 'window:appearance',
  themeFolder: 'themes:folder',
  themesChanged: 'themes:changed',
  saveAppearance: 'preferences:appearance',
  saveShortcuts: 'preferences:shortcuts',
  saveEditor: 'preferences:editor',
  licenses: 'application:licenses',
  uploadImages: 'image:upload',
  cancelUpload: 'image:cancel',
  uploadProgress: 'image:progress',
  detectUploader: 'image:detect',
  imageAction: 'image:action',
  editorChanged: 'preferences:editorChanged',
  shortcutsChanged: 'preferences:shortcutsChanged',
  appearanceChanged: 'preferences:appearanceChanged',
  toggleWindow: 'window:toggle',
  spellingMenu: 'editor:spellingMenu',
  searchFolder: 'editor:searchFolder',
  unknownWords: 'editor:unknownWords',
  bootstrap: 'app:bootstrap',
  newDocument: 'document:new',
  openDocuments: 'dialog:openDocuments',
  reopenClosed: 'files:reopenClosed',
  listVersions: 'files:listVersions',
  previewVersion: 'files:previewVersion',
  dropFiles: 'files:drop',
  takeLaunch: 'files:takeLaunch',
  recentFiles: 'files:recent',
  openRecent: 'files:openRecent',
  clearRecent: 'files:clearRecent',
  saveDocument: 'document:save',
  releaseDocument: 'document:release',
  confirmClose: 'dialog:confirmClose',
  windowReadyToClose: 'window:readyToClose',
  openExternal: 'shell:openExternal',
  writeClipboard: 'clipboard:writeText',
  exportDocument: 'document:export',
  command: 'app:command',
} as const;

export class DocumentError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'DocumentError';
  }
}
