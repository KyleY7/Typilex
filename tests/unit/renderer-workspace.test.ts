import { describe, expect, it, vi } from 'vitest';
import type { TransactionSpec } from '@codemirror/state';
import type {
  DesktopApi,
  OpenedDocument,
  Result,
  ReopenedDocument,
  SaveRequest,
  SavedDocument,
} from '../../src/shared/contracts';
import { isDirty, WorkspaceController } from '../../src/renderer/editor/workspace';
import type { DocumentTab } from '../../src/renderer/editor/workspace';
import type { RecentFile } from '../../src/shared/recent-files';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function document(id: string, text = ''): OpenedDocument {
  return {
    id,
    text,
    path: null,
    name: `${id}.md`,
    encoding: 'utf8',
    bom: false,
    defaultLineEnding: 'LF',
    diskVersion: null,
    newlines: [],
    warnings: [],
  };
}

function saved(request: SaveRequest, cancelled = false): Result<SavedDocument> {
  return {
    ok: true,
    value: {
      ...document(request.id),
      path: 'C:\\docs\\saved.md',
      name: 'saved.md',
      diskVersion: `disk-${request.revision}`,
      revision: request.revision,
      cancelled,
    },
  };
}

async function harness() {
  let nextId = 0;
  const desktop = {
    checkDisk: vi.fn(
      async (): Promise<Result<import('../../src/shared/disk-change').DiskStatus>> => ({
        ok: true,
        value: { kind: 'unchanged' },
      }),
    ),
    adoptDisk: vi.fn(),
    onDiskHint: vi.fn(() => () => {}),
    setAutosave: vi.fn(async (settings: import('../../src/shared/autosave').AutosaveSettings) => ({
      ok: true as const,
      value: settings,
    })),
    onAutosave: vi.fn(() => () => {}),
    saveAppearance: vi.fn(async () => ({ ok: true as const, value: null })),
    saveShortcuts: vi.fn(async () => ({ ok: true as const, value: null })),
    onShortcuts: vi.fn(() => () => {}),
    saveEditor: vi.fn(async () => ({ ok: true as const, value: null })),
    onEditorSettings: vi.fn(() => () => {}),
    licenses: vi.fn(),
    imageAction: vi.fn(),
    uploadImages: vi.fn(),
    cancelUpload: vi.fn(),
    onUploadProgress: vi.fn(() => () => {}),
    detectUploader: vi.fn(),
    themeFolder: vi.fn(async () => ({ ok: true as const, value: { themes: [], warnings: [] } })),
    onThemes: vi.fn(() => () => {}),
    onAppearance: vi.fn(() => () => {}),
    setWindowAppearance: vi.fn(async (): Promise<Result<null>> => ({ ok: true, value: null })),
    spellWords: async () => null,
    searchFolder: vi.fn(),
    spellingMenu: async () => ({ ok: true as const, value: null }),
    toggleWindow: vi.fn(async (): Promise<Result<boolean>> => ({ ok: true, value: true })),
    cancelImagePreviews: vi.fn(async () => ({ ok: true as const, value: null })),
    loadImage: vi.fn(async () => ({
      ok: false as const,
      error: { code: 'IMAGE_UNAVAILABLE', message: 'No image in this fixture' },
    })),
    renderDiagram: vi.fn(async () => ({
      ok: true as const,
      value: { ok: false as const, error: 'No diagram in this workspace fixture' },
    })),
    bootstrap: vi.fn(async () => ({
      ok: true as const,
      value: { platform: 'win32', version: '0.1.0', nonce: 'test-nonce', milestone: 'M0' as const },
    })),
    newDocument: vi.fn(async () => ({
      ok: true as const,
      value: document(`document-${++nextId}`),
    })),
    openDocuments: vi.fn(async (): Promise<Result<OpenedDocument[]>> => ({ ok: true, value: [] })),
    snapshotDraft: vi.fn(),
    clearDraft: vi.fn(),
    listDrafts: vi.fn(),
    previewDraft: vi.fn(),
    restoreDraft: vi.fn(),
    discardDraft: vi.fn(),
    detachTab: vi.fn(),
    acceptTab: vi.fn(),
    rejectTab: vi.fn(),
    pathMenu: vi.fn(),
    pathAction: vi.fn(),
    onPathsChanged: vi.fn<DesktopApi['onPathsChanged']>(() => () => {}),
    listVersions: vi.fn(),
    previewVersion: vi.fn(),
    reopenClosed: vi.fn(async (): Promise<Result<ReopenedDocument | null>> => ({
      ok: true,
      value: null,
    })),
    openFolder: vi.fn(
      async (): Promise<Result<import('../../src/shared/folders').FolderRoot | null>> => ({
        ok: true,
        value: null,
      }),
    ),
    readFolder: vi.fn(async () => ({
      ok: true as const,
      value: { entries: [], truncated: false },
    })),
    openFolderDocument: vi.fn(async () => ({
      ok: true as const,
      value: document('folder-document'),
    })),
    recentFiles: vi.fn(async (): Promise<Result<RecentFile[]>> => ({ ok: true, value: [] })),
    openRecent: vi.fn(async () => ({ ok: true as const, value: document('recent') })),
    clearRecent: vi.fn(async () => ({ ok: true as const, value: true })),
    saveDocument: vi.fn(async (request: SaveRequest): Promise<Result<SavedDocument>> =>
      saved(request),
    ),
    releaseDocument: vi.fn(async (): Promise<Result<null>> => ({ ok: true, value: null })),
    exportDocument: vi.fn(async () => ({ ok: true as const, value: { canceled: true } })),
    writeClipboard: vi.fn(async (): Promise<Result<null>> => ({ ok: true, value: null })),
    confirmClose: vi.fn(async (): Promise<Result<'save' | 'discard' | 'cancel'>> => ({
      ok: true,
      value: 'cancel',
    })),
    windowReadyToClose: vi.fn(async (): Promise<Result<null>> => ({ ok: true, value: null })),
    openExternal: vi.fn(async (): Promise<Result<null>> => ({ ok: true, value: null })),
    onCommand: vi.fn(() => () => {}),
    onFileDrop: vi.fn(() => () => {}),
    takeLaunch: vi.fn(async () => ({ ok: true as const, value: null })),
  } satisfies DesktopApi;
  const controller = new WorkspaceController(desktop);
  await controller.initialize();
  return { controller, desktop };
}

// Unit-only adapter: drive real CM transactions without constructing a browser view.
// Nothing is attached to window and no production testing API is added.
function active(controller: WorkspaceController): DocumentTab {
  const tab = Reflect.get(controller, 'active') as DocumentTab | undefined;
  if (!tab) throw new Error('Expected an active document');
  return tab;
}

function transact(controller: WorkspaceController, spec: TransactionSpec): void {
  const tab = active(controller);
  const transaction = tab.state.update(spec);
  tab.state = transaction.state;
  if (transaction.docChanged) tab.revision += 1;
  (Reflect.get(controller, 'publish') as () => void).call(controller);
}

describe('workspace controller invariants without a DOM', () => {
  it('keeps input concurrent with an explicit reopen and defers automatic saves', async () => {
    const { controller, desktop } = await harness();
    try {
      const file = { ...document('named', 'first'), path: '/named.md', diskVersion: 'first' };
      desktop.openDocuments.mockResolvedValueOnce({ ok: true, value: [file] });
      await controller.run('file.open');
      const pending = deferred<Result<OpenedDocument>>();
      desktop.adoptDisk.mockReturnValueOnce(pending.promise);
      const operation = controller.reopenEncoding('windows-1252');
      await vi.waitFor(() => expect(desktop.adoptDisk).toHaveBeenCalledOnce());
      transact(controller, { changes: { from: 5, insert: '!' } });
      pending.resolve({ ok: true, value: { ...file, text: 'other', encoding: 'windows-1252' } });
      await operation;
      expect(active(controller).state.doc.toString()).toBe('first!');
      expect(active(controller).requiresExplicitSave).toBe(true);
      expect(isDirty(active(controller))).toBe(true);
      expect(desktop.saveDocument).not.toHaveBeenCalled();
    } finally {
      controller.dispose();
    }
  });
  it.each([false, true])(
    'a late save receipt cannot reverse a path notice (removed=%s)',
    async (removed) => {
      const { controller, desktop } = await harness();
      try {
        const file = { ...document('test', 'one'), path: '/old.md', diskVersion: 'initial' };
        desktop.openDocuments.mockResolvedValueOnce({ ok: true, value: [file] });
        await controller.run('file.open');
        transact(controller, { changes: { from: 3, insert: '!' } });
        const pending = deferred<Result<SavedDocument>>();
        desktop.saveDocument.mockReturnValueOnce(pending.promise);
        const saving = controller.run('file.save');
        const request = desktop.saveDocument.mock.calls[0][0];
        const metadata = removed
          ? file
          : { ...file, name: 'new.md', path: '/new.md', diskVersion: 'moved' };
        desktop.onPathsChanged.mock.calls[0][0]({
          refresh: false,
          updates: [{ metadata, removed }],
        });
        pending.resolve(saved(request));
        await saving;
        const tab = active(controller);
        expect(tab.path).toBe(metadata.path);
        expect(tab.diskVersion).toBe(metadata.diskVersion);
        expect(isDirty(tab)).toBe(removed);
      } finally {
        controller.dispose();
      }
    },
  );
  it('rejects stale ownership acknowledgements even for the same document and revision', async () => {
    const { controller, desktop } = await harness();
    try {
      transact(controller, { changes: { from: 0, insert: 'draft' } });
      const tab = active(controller);
      tab.ownershipEpoch = 2;
      desktop.saveDocument.mockImplementationOnce(async (request) => saved(request));
      await controller.run('file.save');
      expect(desktop.saveDocument.mock.calls[0][0].ownershipEpoch).toBe(2);
      expect(controller.getSnapshot().tabs[0].dirty).toBe(true);
      expect(tab.savedRevision).toBe(0);
    } finally {
      controller.dispose();
    }
  });
  it('preserves an edit entered while a clean disk reload was in flight and suspends automatic writes', async () => {
    vi.useFakeTimers();
    const { controller, desktop } = await harness();
    try {
      const file = { ...document('named', 'first'), path: '/named.md', diskVersion: 'first' };
      desktop.openDocuments.mockResolvedValueOnce({ ok: true, value: [file] });
      desktop.checkDisk.mockResolvedValueOnce({
        ok: true,
        value: { kind: 'changed', version: 'second', sameContents: false, bytes: 6 },
      });
      const pending = deferred<Result<OpenedDocument>>();
      desktop.adoptDisk.mockReturnValueOnce(pending.promise);
      await controller.setAutosave({ mode: 'blur', intervalSeconds: 10, onSwitch: true });
      await controller.run('file.open');
      await vi.advanceTimersByTimeAsync(300);
      expect(desktop.adoptDisk).toHaveBeenCalledOnce();
      transact(controller, { changes: { from: 5, insert: ' edited' } });
      pending.resolve({ ok: true, value: { ...file, text: 'second', diskVersion: 'second' } });
      await vi.advanceTimersByTimeAsync(100);
      expect(active(controller).state.doc.toString()).toBe('first edited');
      expect(active(controller).savedState.doc.toString()).toBe('second');
      expect(isDirty(active(controller))).toBe(true);
      controller.windowBlur();
      await vi.advanceTimersByTimeAsync(500);
      expect(desktop.saveDocument).not.toHaveBeenCalled();
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
  it('autowrites only dirty named documents and serializes delayed saves without losing edits', async () => {
    vi.useFakeTimers();
    const { controller, desktop } = await harness();
    try {
      transact(controller, { changes: { from: 0, insert: 'scratch' } });
      await controller.setAutosave({ mode: 'timer', intervalSeconds: 5, onSwitch: true });
      desktop.openDocuments.mockResolvedValue({
        ok: true,
        value: [{ ...document('named', 'old'), path: '/named.md' }],
      });
      await controller.run('file.open');
      await vi.advanceTimersByTimeAsync(5000);
      expect(desktop.saveDocument).not.toHaveBeenCalled();
      const delayed = deferred<Result<SavedDocument>>();
      desktop.saveDocument.mockReturnValueOnce(delayed.promise);
      transact(controller, { changes: { from: 3, insert: '!' } });
      // The interval enqueues work for the next event loop turn.
      await vi.advanceTimersByTimeAsync(5001);
      expect(desktop.saveDocument).toHaveBeenCalledTimes(1);
      const request = desktop.saveDocument.mock.calls[0][0];
      expect(request).toMatchObject({
        id: 'named',
        revision: 1,
        automatic: true,
        saveAs: false,
        text: 'old!',
      });
      transact(controller, { changes: { from: 4, insert: '!' } });
      const named = active(controller);
      controller.activate('document-1');
      await vi.advanceTimersByTimeAsync(450);
      expect(desktop.saveDocument).toHaveBeenCalledTimes(1);
      delayed.resolve(saved(request));
      await vi.advanceTimersByTimeAsync(0);
      expect(isDirty(named)).toBe(true);
      expect(named.savedRevision).toBe(1);
      await vi.advanceTimersByTimeAsync(220);
      expect(desktop.saveDocument).toHaveBeenCalledTimes(2);
      expect(desktop.saveDocument.mock.calls[1][0]).toMatchObject({ revision: 2, text: 'old!!' });
      expect(isDirty(named)).toBe(false);
      expect(isDirty(active(controller))).toBe(true);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it('does not save after disabling a queued trigger or disposing, and never clears dirty on failure', async () => {
    vi.useFakeTimers();
    const { controller, desktop } = await harness();
    try {
      desktop.openDocuments.mockResolvedValue({
        ok: true,
        value: [{ ...document('named', 'old'), path: '/named.md' }],
      });
      await controller.run('file.open');
      transact(controller, { changes: { from: 3, insert: ' new' } });
      controller.windowBlur();
      await vi.advanceTimersByTimeAsync(10000);
      expect(desktop.saveDocument).not.toHaveBeenCalled();
      await controller.setAutosave({ mode: 'blur', intervalSeconds: 5, onSwitch: false });
      controller.windowBlur();
      await controller.setAutosave({ mode: 'off', intervalSeconds: 5, onSwitch: false });
      await vi.advanceTimersByTimeAsync(200);
      expect(desktop.saveDocument).not.toHaveBeenCalled();
      await controller.setAutosave({ mode: 'blur', intervalSeconds: 5, onSwitch: false });
      desktop.saveDocument.mockResolvedValueOnce({
        ok: false,
        error: { code: 'DISK_CONFLICT', message: 'disk changed' },
      });
      controller.windowBlur();
      await vi.advanceTimersByTimeAsync(30);
      expect(isDirty(active(controller))).toBe(true);
      expect(active(controller).savedRevision).toBe(0);
      expect(controller.getSnapshot().notice?.message).toContain('disk changed');
      controller.windowBlur();
      controller.dispose();
      await vi.advanceTimersByTimeAsync(1000);
      expect(desktop.saveDocument).toHaveBeenCalledTimes(1);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it('queues consecutive reopens, retains the old position and skips stale state after a disk change', async () => {
    const { controller, desktop } = await harness();
    const a = { ...document('a', 'one'), path: '/a.md', diskVersion: '1' },
      b = { ...document('b', 'two'), path: '/b.md', diskVersion: '1' };
    desktop.openDocuments.mockResolvedValueOnce({ ok: true, value: [a, b] });
    await controller.run('file.open');
    controller.moveTab('a', 0);
    controller.moveTab('b', -1);
    controller.moveTab('missing', 1);
    expect(controller.getSnapshot().tabs.map((tab) => tab.id)).toEqual(['a', 'document-1', 'b']);
    transact(controller, { selection: { anchor: 2 } });
    await controller.closeTab('b');
    controller.activate('a');
    transact(controller, { selection: { anchor: 3 } });
    await controller.closeTab('a');
    const delayed = deferred<Result<ReopenedDocument | null>>();
    desktop.reopenClosed.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce({
      ok: true,
      value: { previousId: 'b', document: { ...b, id: 'b2' } },
    });
    const first = controller.run('file.reopenClosed'),
      second = controller.run('file.reopenClosed');
    await Promise.resolve();
    expect(desktop.reopenClosed).toHaveBeenCalledTimes(1);
    delayed.resolve({
      ok: true,
      value: { previousId: 'a', document: { ...a, id: 'a2', diskVersion: '2', text: 'x' } },
    });
    await Promise.all([first, second]);
    expect(controller.getSnapshot().tabs.map((tab) => tab.id)).toEqual(['a2', 'document-1', 'b2']);
    expect(active(controller).state.selection.main.head).toBe(2);
    controller.activate('a2');
    expect(active(controller).state.doc.toString()).toBe('x');
    expect(active(controller).state.selection.main.head).toBe(0);
    controller.dispose();
  });
  it('discards a late recent response after the picker closes or its list is cleared', async () => {
    const { controller, desktop } = await harness();
    const pending = deferred<Result<RecentFile[]>>();
    desktop.recentFiles.mockReturnValueOnce(pending.promise);
    const opening = controller.showQuickOpen();
    controller.hideQuickOpen();
    pending.resolve({
      ok: true,
      value: [{ id: 'stale', name: 'stale.md', path: '/stale.md', lastOpened: 1 }],
    });
    await opening;
    expect(controller.getSnapshot()).toMatchObject({ quickOpen: false, recentFiles: [] });
    const clearingPending = deferred<Result<RecentFile[]>>();
    desktop.recentFiles.mockReturnValueOnce(clearingPending.promise);
    const next = controller.showQuickOpen();
    await controller.clearRecent();
    clearingPending.resolve({
      ok: true,
      value: [{ id: 'stale', name: 'stale.md', path: '/stale.md', lastOpened: 1 }],
    });
    await next;
    expect(controller.getSnapshot().recentFiles).toEqual([]);
    controller.dispose();
  });

  it('keeps the picker open and reports a bridge failure when clearing recent files fails', async () => {
    const { controller, desktop } = await harness();
    await controller.showQuickOpen();
    desktop.clearRecent.mockRejectedValueOnce(Error('disk full'));
    await controller.clearRecent();
    expect(controller.getSnapshot()).toMatchObject({
      quickOpen: true,
      recentError: '最近文件清空失败：disk full',
    });
    controller.dispose();
  });
  it('retains the recent list and error when the user cancels a state reset', async () => {
    const { controller, desktop } = await harness();
    desktop.recentFiles.mockResolvedValueOnce({
      ok: false,
      error: { code: 'STATE_INVALID', message: '应用状态文件已损坏' },
    });
    await controller.showQuickOpen();
    const before = controller.getSnapshot();
    desktop.clearRecent.mockResolvedValueOnce({ ok: true, value: false });
    await controller.clearRecent();
    expect(controller.getSnapshot()).toMatchObject({
      quickOpen: true,
      recentFiles: before.recentFiles,
      recentError: before.recentError,
    });
    controller.dispose();
  });
  it('coalesces edit metadata without postponing the fixed notification window', async () => {
    vi.useFakeTimers();
    const { controller } = await harness();
    try {
      const notify = vi.fn();
      controller.subscribe(notify);
      const schedule = Reflect.get(controller, 'schedulePublish') as () => void;
      const edit = (text: string) => {
        const tab = active(controller);
        tab.state = tab.state.update({
          changes: { from: tab.state.doc.length, insert: text },
        }).state;
        tab.revision++;
        schedule.call(controller);
      };
      edit('A');
      await vi.advanceTimersByTimeAsync(20);
      edit('B');
      expect(notify).not.toHaveBeenCalled();
      expect(active(controller).state.doc.toString()).toBe('AB');
      await vi.advanceTimersByTimeAsync(12);
      expect(notify).toHaveBeenCalledTimes(1);
      expect(controller.getSnapshot().tabs[0]).toMatchObject({ revision: 2, dirty: true });
      edit('C');
      controller.dispose();
      await vi.advanceTimersByTimeAsync(100);
      expect(notify).toHaveBeenCalledTimes(1);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it('saves the latest CM state before a pending shell notification', async () => {
    vi.useFakeTimers();
    const { controller, desktop } = await harness();
    try {
      const tab = active(controller);
      tab.state = tab.state.update({ changes: { from: 0, insert: 'latest source' } }).state;
      tab.revision++;
      (Reflect.get(controller, 'schedulePublish') as () => void).call(controller);
      expect(controller.getSnapshot().tabs[0]?.revision).toBe(0);
      await controller.run('file.save');
      expect(desktop.saveDocument.mock.calls[0]![0]).toMatchObject({
        text: 'latest source',
        revision: 1,
      });
      expect(controller.getSnapshot().tabs[0]).toMatchObject({
        revision: 1,
        savedRevision: 1,
        dirty: false,
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it('keeps source text, EOL arrays and CodeMirror state out of React snapshots', async () => {
    const { controller } = await harness();
    transact(controller, { changes: { from: 0, insert: 'sole editable source' } });
    const snapshot = controller.getSnapshot();
    expect(snapshot.tabs[0]).toMatchObject({ dirty: true, revision: 1 });
    for (const key of ['text', 'newlines', 'state', 'savedState']) {
      expect(snapshot.tabs[0]).not.toHaveProperty(key);
    }
    expect(active(controller)).not.toHaveProperty('text');
    expect(active(controller)).not.toHaveProperty('newlines');
    controller.dispose();
  });

  it('does not compare document text again for selection-only state changes', async () => {
    const { controller } = await harness();
    transact(controller, { changes: { from: 0, insert: 'selection cache' } });
    await controller.run('file.save');
    const tab = active(controller);
    const compare = vi.spyOn(tab.state.doc, 'eq');
    for (let index = 0; index < 100; index += 1) {
      transact(controller, { selection: { anchor: index % (tab.state.doc.length + 1) } });
      expect(isDirty(tab)).toBe(false);
    }
    expect(compare).not.toHaveBeenCalled();
    compare.mockRestore();
    controller.dispose();
  });

  it('acknowledges only the captured save baseline while later edits remain dirty', async () => {
    const { controller, desktop } = await harness();
    const pending = deferred<Result<SavedDocument>>();
    desktop.saveDocument.mockImplementationOnce(() => pending.promise);
    transact(controller, { changes: { from: 0, insert: 'snapshot A' } });
    const operation = controller.run('file.save');
    const request = desktop.saveDocument.mock.calls[0]![0];
    expect(request).toMatchObject({ text: 'snapshot A', revision: 1 });
    transact(controller, { changes: { from: 10, insert: ' + later B' } });
    pending.resolve(saved(request));
    await operation;
    expect(controller.getSnapshot().tabs[0]).toMatchObject({
      dirty: true,
      revision: 2,
      savedRevision: 1,
      saving: false,
    });
    expect(active(controller).state.doc.toString()).toBe('snapshot A + later B');
    await controller.run('file.save');
    expect(desktop.saveDocument.mock.calls[1]![0].text).toBe('snapshot A + later B');
    expect(controller.getSnapshot().tabs[0]?.dirty).toBe(false);
    controller.dispose();
  });

  it('queues a repeated save behind the first and saves the newer revision', async () => {
    const { controller, desktop } = await harness();
    const first = deferred<Result<SavedDocument>>();
    const second = deferred<Result<SavedDocument>>();
    desktop.saveDocument
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    transact(controller, { changes: { from: 0, insert: 'A' } });
    const saveA = controller.run('file.save');
    const saveAgain = controller.run('file.save');
    transact(controller, { changes: { from: 1, insert: 'B' } });
    expect(desktop.saveDocument).toHaveBeenCalledTimes(1);
    first.resolve(saved(desktop.saveDocument.mock.calls[0]![0]));
    await vi.waitFor(() => expect(desktop.saveDocument).toHaveBeenCalledTimes(2));
    expect(desktop.saveDocument.mock.calls[1]![0]).toMatchObject({ text: 'AB', revision: 2 });
    second.resolve(saved(desktop.saveDocument.mock.calls[1]![0]));
    await Promise.all([saveA, saveAgain]);
    expect(controller.getSnapshot().tabs[0]).toMatchObject({
      dirty: false,
      savedRevision: 2,
      saving: false,
    });
    controller.dispose();
  });

  it('keeps the original baseline, path and history when writing a delayed copy of an untitled document', async () => {
    const { controller, desktop } = await harness();
    const original = active(controller),
      baseline = original.savedState;
    transact(controller, { changes: { from: 0, insert: 'one' } });
    const delayed = deferred<Result<SavedDocument>>();
    desktop.saveDocument.mockReturnValueOnce(delayed.promise);
    const task = controller.run('file.saveCopy');
    const req = desktop.saveDocument.mock.calls[0][0];
    expect(req).toMatchObject({ copyOnly: true, text: 'one', revision: 1, saveAs: false });
    transact(controller, { changes: { from: 3, insert: ' two' } });
    const current = original.state;
    delayed.resolve(saved(req));
    await task;
    expect(active(controller).state).toBe(current);
    expect(original.savedState).toBe(baseline);
    expect(controller.getSnapshot().tabs[0]).toMatchObject({
      path: null,
      dirty: true,
      revision: 2,
      savedRevision: 0,
    });
    controller.dispose();
  });

  it('keeps the baseline and dirty state after save cancellation or failure', async () => {
    const { controller, desktop } = await harness();
    transact(controller, { changes: { from: 0, insert: 'unsaved' } });
    const baseline = active(controller).savedState;
    desktop.saveDocument.mockImplementationOnce(async (request) => saved(request, true));
    await controller.run('file.saveAs');
    expect(active(controller).savedState).toBe(baseline);
    expect(controller.getSnapshot().tabs[0]).toMatchObject({
      dirty: true,
      savedRevision: 0,
      path: null,
    });
    desktop.saveDocument.mockResolvedValueOnce({
      ok: false,
      error: { code: 'WRITE_FAILED', message: '磁盘写入失败' },
    });
    await controller.run('file.save');
    expect(active(controller).savedState).toBe(baseline);
    expect(controller.getSnapshot()).toMatchObject({
      notice: { kind: 'error', message: '磁盘写入失败' },
    });
    expect(controller.getSnapshot().tabs[0]).toMatchObject({
      dirty: true,
      saving: false,
      path: null,
    });
    controller.dispose();
  });

  it('allows retry after a bridge synchronously throws during save', async () => {
    const { controller, desktop } = await harness();
    transact(controller, { changes: { from: 0, insert: 'retry me' } });
    desktop.saveDocument.mockImplementationOnce(() => {
      throw new Error('bridge unavailable');
    });
    await controller.run('file.save');
    expect(controller.getSnapshot().tabs[0]).toMatchObject({ dirty: true, saving: false });
    expect(active(controller).lastSave).toBeUndefined();
    await controller.run('file.save');
    expect(desktop.saveDocument).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().tabs[0]?.dirty).toBe(false);
    controller.dispose();
  });

  it('freezes edits during close approval and restores editing after cancellation', async () => {
    const { controller, desktop } = await harness();
    transact(controller, { changes: { from: 0, insert: 'keep' } });
    const confirmation = deferred<Result<'save' | 'discard' | 'cancel'>>();
    desktop.confirmClose.mockImplementationOnce(() => confirmation.promise);
    const closing = controller.closeTab(active(controller).id);
    transact(controller, { changes: { from: 4, insert: ' rejected' } });
    await controller.run('file.new');
    expect(active(controller).state.doc.toString()).toBe('keep');
    expect(desktop.newDocument).toHaveBeenCalledTimes(1);
    confirmation.resolve({ ok: true, value: 'cancel' });
    await closing;
    expect(desktop.releaseDocument).not.toHaveBeenCalled();
    expect(controller.getSnapshot()).toMatchObject({ closing: false });
    transact(controller, { changes: { from: 4, insert: ' accepted' } });
    expect(active(controller).state.doc.toString()).toBe('keep accepted');
    controller.dispose();
  });

  it('releases a dirty tab only after its close save succeeds', async () => {
    const { controller, desktop } = await harness();
    transact(controller, { changes: { from: 0, insert: 'save before close' } });
    desktop.confirmClose.mockResolvedValueOnce({ ok: true, value: 'save' });
    const pending = deferred<Result<SavedDocument>>();
    desktop.saveDocument.mockImplementationOnce(() => pending.promise);
    const closing = controller.closeTab(active(controller).id);
    await vi.waitFor(() => expect(desktop.saveDocument).toHaveBeenCalledTimes(1));
    expect(desktop.releaseDocument).not.toHaveBeenCalled();
    expect(controller.getSnapshot().tabs[0]?.dirty).toBe(true);
    transact(controller, { changes: { from: 0, insert: 'blocked ' } });
    pending.resolve(saved(desktop.saveDocument.mock.calls[0]![0]));
    await closing;
    expect(desktop.releaseDocument).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot()).toMatchObject({ tabs: [], activeId: null, closing: false });
    controller.dispose();
  });

  it('keeps the tab if Save As is cancelled during close or release fails', async () => {
    const { controller, desktop } = await harness();
    transact(controller, { changes: { from: 0, insert: 'must survive' } });
    const id = active(controller).id;
    desktop.confirmClose.mockResolvedValueOnce({ ok: true, value: 'save' });
    desktop.saveDocument.mockImplementationOnce(async (request) => saved(request, true));
    await controller.closeTab(id);
    expect(desktop.releaseDocument).not.toHaveBeenCalled();
    desktop.confirmClose.mockResolvedValueOnce({ ok: true, value: 'discard' });
    desktop.releaseDocument.mockResolvedValueOnce({
      ok: false,
      error: { code: 'RELEASE_FAILED', message: '释放失败' },
    });
    await controller.closeTab(id);
    expect(controller.getSnapshot().tabs[0]).toMatchObject({ id, dirty: true });
    expect(controller.getSnapshot()).toMatchObject({
      closing: false,
      notice: { message: '释放失败' },
    });
    controller.dispose();
  });

  it('does not close the window or release any tab when a later dirty tab cancels', async () => {
    const { controller, desktop } = await harness();
    transact(controller, { changes: { from: 0, insert: 'first' } });
    await controller.run('file.new');
    transact(controller, { changes: { from: 0, insert: 'second' } });
    desktop.confirmClose
      .mockResolvedValueOnce({ ok: true, value: 'discard' })
      .mockResolvedValueOnce({ ok: true, value: 'cancel' });
    await controller.requestWindowClose();
    expect(desktop.windowReadyToClose).not.toHaveBeenCalled();
    expect(desktop.releaseDocument).not.toHaveBeenCalled();
    expect(controller.getSnapshot().tabs).toHaveLength(2);
    expect(controller.getSnapshot().tabs.every((tab) => tab.dirty)).toBe(true);
    expect(controller.getSnapshot().closing).toBe(false);
    controller.dispose();
  });

  it('waits for an already pending open operation before approving window close', async () => {
    const { controller, desktop } = await harness();
    const pending = deferred<Result<OpenedDocument[]>>();
    desktop.openDocuments.mockImplementationOnce(() => pending.promise);
    const opening = controller.run('file.open');
    const closing = controller.requestWindowClose();
    await Promise.resolve();
    expect(desktop.windowReadyToClose).not.toHaveBeenCalled();
    pending.resolve({ ok: true, value: [document('late-open', 'opened from disk')] });
    await Promise.all([opening, closing]);
    expect(controller.getSnapshot().tabs.map((tab) => tab.id)).toContain('late-open');
    expect(desktop.windowReadyToClose).toHaveBeenCalledTimes(1);
    controller.dispose();
  });
});
