import { test, expect } from '@playwright/test';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { roundtripFixtures, writeRoundtripFixtures } from '../fixtures/m0-fixtures';
import {
  activeTab,
  dialogCount,
  expectDirty,
  finishDesktopTrace,
  selectAllAndType,
  setDialogs,
  shortcut,
  type RunningEditor,
} from './electron-helpers';
import { launchNativeEditor as launchEditor } from './native-electron';

test.describe.configure({ timeout: 60_000 });
test.use({ trace: 'off' });

let editor: RunningEditor;

test.beforeEach(async () => {
  editor = await launchEditor();
  await editor.app.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
  await editor.app.evaluate(() => {
    const io = process.getBuiltinModule('fs/promises');
    const observed = globalThis as typeof globalThis & { __renameErrors: unknown[] };
    observed.__renameErrors = [];
    const rename = io.rename;
    io.rename = async (source, target) => {
      try {
        await rename(source, target);
      } catch (error) {
        const failure = error as NodeJS.ErrnoException;
        observed.__renameErrors.push({ code: failure.code, syscall: failure.syscall });
        throw error;
      }
    };
  });
  await sourceMode();
});

async function sourceMode(): Promise<void> {
  if ((await editor.page.locator('.workspace').getAttribute('data-mode')) !== 'source') {
    await editor.page.getByRole('button', { name: '源码模式', exact: true }).click();
  }
  await expect(editor.page.locator('.workspace')).toHaveAttribute('data-mode', 'source');
}

// Playwright requires the unused fixture argument to use object destructuring.
// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  if (editor && !editor.page.isClosed()) {
    await editor.page.screenshot({ path: testInfo.outputPath('editor.png'), fullPage: true });
    if (testInfo.status !== testInfo.expectedStatus) {
      const errors = await editor.app.evaluate(
        () => (globalThis as typeof globalThis & { __renameErrors: unknown[] }).__renameErrors,
      );
      await testInfo.attach('file-rename-errors', {
        body: Buffer.from(JSON.stringify(errors)),
        contentType: 'application/json',
      });
    }
  }
  try {
    if (editor) await finishDesktopTrace(editor, testInfo);
  } finally {
    await editor?.close();
  }
});

async function expectBytes(path: string, expected: Buffer): Promise<void> {
  try {
    await expect
      .poll(async () => {
        try {
          return (await readFile(path)).equals(expected);
        } catch {
          return false;
        }
      })
      .toBe(true);
  } catch (error) {
    await test.info().attach('expected-file-bytes', {
      body: expected,
      contentType: 'application/octet-stream',
    });
    const actual = await readFile(path).catch(() => Buffer.from('File not readable'));
    await test.info().attach('actual-file-bytes', {
      body: actual,
      contentType: 'application/octet-stream',
    });
    throw error;
  }
}

async function openPaths(paths: string[]): Promise<void> {
  await setDialogs(editor.app, { openPaths: paths });
  await shortcut(editor.page, 'O');
  const name = basename(paths[0]!).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await expect(
    editor.page.getByRole('tab', { name: new RegExp(`^${name}(?: •)?$`) }),
  ).toBeVisible();
  await sourceMode();
}

// eslint-disable-next-line no-empty-pattern
test('full syntax demo remains editable source and byte-identical on Save As', async ({}, testInfo) => {
  const { page, app, directory } = editor;
  const bytes = await readFile(resolve('tests/fixtures/demo.md'));
  const path = join(directory, 'demo.md');
  const savedPath = join(directory, 'demo-copy.md');
  await writeFile(path, bytes);
  await mkdir(join(directory, 'assets'));
  await writeFile(
    join(directory, 'assets/seed.svg'),
    await readFile(resolve('tests/fixtures/assets/seed.svg')),
  );
  await openPaths([path]);
  await expect(activeTab(page)).toContainText('demo.md');
  await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'source');
  await expect(page.locator('.cm-content')).toContainText('typora-copy-images-to');
  await expect(page.locator('.cm-content')).toContainText('# 一页中的万种表达');
  await page.screenshot({ path: testInfo.outputPath('full-syntax-demo-source.png') });
  await setDialogs(app, { savePath: savedPath });
  await shortcut(page, 'Shift+S');
  await expectBytes(savedPath, bytes);
  await expectDirty(page, false);
});

test('new → type → undo/redo → save → close → reopen uses real disk contents', async () => {
  const { page, app, directory } = editor;
  const path = join(directory, 'new document 中文.md');
  const text = '# M0 验收\n\nType, save, reopen.\n';
  const countBefore = await page.getByRole('tab').count();
  await shortcut(page, 'N');
  await expect(page.getByRole('tab')).toHaveCount(countBefore + 1);
  await sourceMode();
  await selectAllAndType(page, text);
  await expectDirty(page, true);
  await shortcut(page, 'Z');
  await expect(page.locator('.cm-content')).not.toContainText('Type, save, reopen.');
  await shortcut(page, 'Shift+Z');
  await expect(page.locator('.cm-content')).toContainText('Type, save, reopen.');
  if (process.platform === 'win32') {
    await shortcut(page, 'Z');
    await expect(page.locator('.cm-content')).not.toContainText('Type, save, reopen.');
    await shortcut(page, 'Y');
    await expect(page.locator('.cm-content')).toContainText('Type, save, reopen.');
  }
  await setDialogs(app, { savePath: path });
  await shortcut(page, 'S');
  await expectBytes(path, Buffer.from(text));
  await expectDirty(page, false);
  await expect(activeTab(page)).toContainText('new document 中文.md');
  await shortcut(page, 'W');
  await openPaths([path]);
  await expect(activeTab(page)).toContainText('new document 中文.md');
  await expect(page.locator('.cm-content')).toContainText('Type, save, reopen.');
  await expectDirty(page, false);
});

for (const fixture of roundtripFixtures) {
  test(`byte-preserving Save As and edited save: ${fixture.name}`, async () => {
    const { page, app, directory } = editor;
    await writeRoundtripFixtures(directory);
    const originalPath = join(directory, fixture.name);
    const copyPath = join(directory, `copy-${fixture.name}`);
    await openPaths([originalPath]);
    await expect(activeTab(page)).toContainText(fixture.name);
    await expectDirty(page, false);
    if (fixture.logicalText) {
      await expect(page.locator('.cm-content')).toContainText(fixture.logicalText.split('\n')[0]!);
    }
    await setDialogs(app, { savePath: copyPath });
    await shortcut(page, 'Shift+S');
    await expectBytes(copyPath, fixture.bytes);
    await expect(activeTab(page)).toContainText(`copy-${fixture.name}`);
    await page.locator('.cm-content').click();
    await shortcut(page, 'End');
    await page.keyboard.insertText('END');
    await expectDirty(page, true);
    await shortcut(page, 'S');
    await expectBytes(copyPath, Buffer.concat([fixture.bytes, fixture.suffixBytes]));
    await expectBytes(originalPath, fixture.bytes);
    await expectDirty(page, false);
    await shortcut(page, 'W');
    await openPaths([copyPath]);
    await expect(activeTab(page)).toContainText(`copy-${fixture.name}`);
    // The final characters must come from the file reopened through the file pipeline.
    await page.locator('.cm-content').click();
    await shortcut(page, 'End');
    await expect(page.locator('.cm-content')).toContainText('END');
    await expectDirty(page, false);
  });
}

test('Save As cancellation and a disk error keep dirty state and the original bytes', async () => {
  const { page, app, directory } = editor;
  const path = join(directory, 'original.md');
  const baseline = Buffer.from('baseline');
  await writeFile(path, baseline);
  await openPaths([path]);
  await expect(activeTab(page)).toContainText('original.md');
  await selectAllAndType(page, 'changed buffer');
  const saveCount = await dialogCount(app, 'save');
  await setDialogs(app, { savePath: null });
  await shortcut(page, 'Shift+S');
  await expect.poll(() => dialogCount(app, 'save')).toBe(saveCount + 1);
  await expectDirty(page, true);
  await expectBytes(path, baseline);
  const directoryTarget = join(directory, 'cannot-replace-a-directory.md');
  await mkdir(directoryTarget);
  await setDialogs(app, { savePath: directoryTarget });
  await shortcut(page, 'Shift+S');
  await expect(page.getByRole('alert')).toBeVisible();
  await expectDirty(page, true);
  await expectBytes(path, baseline);
  await access(directoryTarget);
});

test('typing while Save As waits preserves a newer dirty revision', async () => {
  const { page, app, directory } = editor;
  const path = join(directory, 'save-race.md');
  await selectAllAndType(page, 'snapshot A');
  await setDialogs(app, { savePath: path, saveDelayMs: 800 });
  const saveCount = await dialogCount(app, 'save');
  await shortcut(page, 'S');
  await expect.poll(() => dialogCount(app, 'save')).toBe(saveCount + 1);
  await page.keyboard.insertText(' + later B');
  await expectBytes(path, Buffer.from('snapshot A'));
  await expect(page.locator('.cm-content')).toContainText('snapshot A + later B');
  await expectDirty(page, true);
  await shortcut(page, 'S');
  await expectBytes(path, Buffer.from('snapshot A + later B'));
  await expectDirty(page, false);
});

test('tabs retain independent unsaved contents and undo history', async () => {
  const { page, directory } = editor;
  const first = join(directory, 'first.md');
  const second = join(directory, 'second.md');
  await writeFile(first, 'first baseline');
  await writeFile(second, 'second baseline');
  await openPaths([first, second]);
  await expect(page.getByRole('tab', { name: 'first.md', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'second.md', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'first.md', exact: true }).click();
  await selectAllAndType(page, 'first changed');
  await page.getByRole('tab', { name: 'second.md', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('second baseline');
  await selectAllAndType(page, 'second changed');
  await page.getByRole('tab', { name: /first\.md/ }).click();
  await expect(page.locator('.cm-content')).toContainText('first changed');
  await page.locator('.cm-content').click();
  await shortcut(page, 'Z');
  await expect(page.locator('.cm-content')).toContainText('first baseline');
  await expectDirty(page, false);
  await page.getByRole('tab', { name: /second\.md/ }).click();
  await expect(page.locator('.cm-content')).toContainText('second changed');
  await expectDirty(page, true);
});

test('partial multi-file open keeps the successful document and reports the missing file', async () => {
  const { page, directory } = editor;
  const validPath = join(directory, 'available.md');
  const missingPath = join(directory, 'missing-file.md');
  await writeFile(validPath, 'available document');
  const countBefore = await page.getByRole('tab').count();
  await openPaths([validPath, missingPath]);
  await expect(activeTab(page)).toContainText('available.md');
  await expect(page.getByRole('tab')).toHaveCount(countBefore + 1);
  await expect(page.locator('.cm-content')).toContainText('available document');
  await expect(page.getByRole('alert')).toContainText('missing-file.md');
  await selectAllAndType(page, 'retained unsaved text');
  const identity = await activeTab(page).getAttribute('data-document-id');
  await openPaths([validPath]);
  await expect(activeTab(page)).toHaveAttribute('data-document-id', identity!);
  await expect(page.getByRole('tab')).toHaveCount(countBefore + 1);
  await expect(page.locator('.cm-content')).toContainText('retained unsaved text');
  await expectDirty(page, true);
});

test('dirty tab close cancel retains text, then save closes only after successful write', async () => {
  const { page, app, directory } = editor;
  const path = join(directory, 'close-saved.md');
  await selectAllAndType(page, 'close protection');
  const tabCount = await page.getByRole('tab').count();
  const documentId = await activeTab(page).getAttribute('data-document-id');
  expect(documentId).toBeTruthy();
  const closeCount = await dialogCount(app, 'close');
  await setDialogs(app, { closeChoice: 'cancel' });
  await shortcut(page, 'W');
  await expect.poll(() => dialogCount(app, 'close')).toBe(closeCount + 1);
  await expect(page.getByRole('tab')).toHaveCount(tabCount);
  await expect(page.locator('.cm-content')).toContainText('close protection');
  await expectDirty(page, true);
  await setDialogs(app, { closeChoice: 'save', savePath: path });
  await shortcut(page, 'W');
  await expectBytes(path, Buffer.from('close protection'));
  // Closing the final tab may create a new blank document; the old identity is gone.
  await expect(page.locator(`[role="tab"][data-document-id="${documentId}"]`)).toHaveCount(0);
});

test('native window close cancel preserves a live window and dirty buffer', async () => {
  const { page, app } = editor;
  await selectAllAndType(page, 'window close protection');
  await setDialogs(app, { closeChoice: 'cancel' });
  const closeCount = await dialogCount(app, 'close');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
  await expect.poll(() => dialogCount(app, 'close')).toBe(closeCount + 1);
  expect(page.isClosed()).toBe(false);
  await expect(page.locator('.cm-content')).toContainText('window close protection');
  await expectDirty(page, true);
});

test('choosing save while closing and then cancelling Save As keeps the tab open', async () => {
  const { page, app } = editor;
  await selectAllAndType(page, 'not yet saved');
  const documentId = await activeTab(page).getAttribute('data-document-id');
  const saveCount = await dialogCount(app, 'save');
  await setDialogs(app, { closeChoice: 'save', savePath: null });
  await shortcut(page, 'W');
  await expect.poll(() => dialogCount(app, 'save')).toBe(saveCount + 1);
  await expect(activeTab(page)).toHaveAttribute('data-document-id', documentId!);
  await expect(page.locator('.cm-content')).toContainText('not yet saved');
  await expectDirty(page, true);
});

test('production runtime keeps sandbox, isolation, limited bridge, and strict script CSP', async () => {
  const { page, app } = editor;
  const runtime = await page.evaluate(() => ({
    require: typeof (globalThis as Record<string, unknown>).require,
    process: typeof (globalThis as Record<string, unknown>).process,
    bridge: Object.keys(window.desktop).sort(),
    origin: location.origin,
    protocol: location.protocol,
  }));
  expect(runtime.require).toBe('undefined');
  expect(runtime.process).toBe('undefined');
  expect(runtime.protocol).not.toBe('file:');
  expect(runtime.protocol).not.toMatch(/^https?:$/);
  expect(runtime.bridge).toEqual(
    [
      'bootstrap',
      'clearRecent',
      'confirmClose',
      'loadImage',
      'cancelImagePreviews',
      'newDocument',
      'onCommand',
      'onDiskHint',
      'checkDisk',
      'adoptDisk',
      'setAutosave',
      'onAutosave',
      'onFileDrop',
      'takeLaunch',
      'openDocuments',
      'openExternal',
      'openFolder',
      'readFolder',
      'searchFolder',
      'openFolderDocument',
      'openRecent',
      'reopenClosed',
      'snapshotDraft',
      'clearDraft',
      'listDrafts',
      'previewDraft',
      'restoreDraft',
      'discardDraft',
      'detachTab',
      'acceptTab',
      'rejectTab',
      'pathMenu',
      'pathAction',
      'onPathsChanged',
      'listVersions',
      'previewVersion',
      'recentFiles',
      'releaseDocument',
      'renderDiagram',
      'saveDocument',
      'setWindowAppearance',
      'themeFolder',
      'onThemes',
      'saveAppearance',
      'saveShortcuts',
      'onShortcuts',
      'saveEditor',
      'onEditorSettings',
      'licenses',
      'imageAction',
      'uploadImages',
      'cancelUpload',
      'onUploadProgress',
      'detectUploader',
      'onAppearance',
      'toggleWindow',
      'spellWords',
      'spellingMenu',
      'windowReadyToClose',
      'writeClipboard',
      'exportDocument',
    ].sort(),
  );
  const preferences = await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents;
    if (!contents) throw new Error('No app window');
    // Electron retains this runtime accessor but omits it from its public declarations.
    // Fail explicitly if the locked runtime stops exposing it; never assume the values.
    const inspectable = contents as typeof contents & {
      getLastWebPreferences?: () => import('electron').WebPreferences;
    };
    if (!inspectable.getLastWebPreferences)
      throw new Error('Runtime preference accessor unavailable');
    const prefs = inspectable.getLastWebPreferences();
    return {
      contextIsolation: prefs.contextIsolation,
      nodeIntegration: prefs.nodeIntegration,
      sandbox: prefs.sandbox,
      webSecurity: prefs.webSecurity,
    };
  });
  expect(preferences).toEqual({
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
  });
  const csp = await page.evaluate(async () => {
    const marker = '__myeditorInlineScriptRan';
    const violation = new Promise<string>((done) => {
      document.addEventListener(
        'securitypolicyviolation',
        (event) => done(event.violatedDirective),
        {
          once: true,
        },
      );
      setTimeout(() => done('no-event'), 1000);
    });
    const script = document.createElement('script');
    script.textContent = `globalThis.${marker} = true`;
    document.head.append(script);
    const directive = await violation;
    script.remove();
    return { directive, ran: Boolean((globalThis as Record<string, unknown>)[marker]) };
  });
  expect(csp.ran).toBe(false);
  expect(csp.directive).toMatch(/^script-src/);
  const invalidPreview = await page.evaluate(() => window.desktop.cancelImagePreviews(''));
  expect(invalidPreview.ok).toBe(false);
  const badScheme = await page.evaluate(() => window.desktop.openExternal('javascript:alert(1)'));
  expect(badScheme.ok).toBe(false);
  const forged = await page.evaluate(() =>
    window.desktop.saveDocument({
      id: '../outside',
      revision: 1,
      text: 'hostile',
      newlines: [],
      defaultLineEnding: 'LF',
      encoding: 'utf8',
      bom: false,
      saveAs: false,
    }),
  );
  expect(forged.ok).toBe(false);
  const deniedResources = await app.evaluate(async ({ BrowserWindow, net }) => {
    const current = BrowserWindow.getAllWindows()[0]?.webContents.getURL();
    if (!current) throw new Error('Missing app URL');
    const traversal = current.replace('index.html', '..%2f..%2fpackage.json');
    const unknownCapability = current.replace(/\/w\/[^/]+\//, '/w/not-authorized/');
    const responses = await Promise.all([net.fetch(traversal), net.fetch(unknownCapability)]);
    return responses.map((response) => response.status);
  });
  expect(deniedResources).toEqual([404, 404]);
});

test('an untrusted sandboxed sender and unknown IPC channel are rejected', async () => {
  const hostilePreload = resolve('tests/e2e/hostile-preload.cjs');
  const result = await editor.app.evaluate(async ({ BrowserWindow }, preload) => {
    const hostile = new BrowserWindow({
      show: false,
      webPreferences: {
        preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });
    try {
      await hostile.loadURL('about:blank');
      return (await hostile.webContents.executeJavaScript(`Promise.all([
        window.attack.invoke('app:bootstrap'),
        window.attack.invoke('myeditor:unknown-channel'),
        window.attack.invoke('document:save', { id: '../outside', text: 'hostile' }),
        window.attack.invoke('clipboard:writeText', 'untrusted clipboard write'),
        window.attack.invoke('window:appearance', 'dark'),
        window.attack.invoke('themes:folder',false),
        window.attack.invoke('preferences:appearance',{}),
        window.attack.invoke('editor:unknownWords',['example']),
        window.attack.invoke('editor:searchFolder',{}),
        window.attack.invoke('editor:spellingMenu',{word:'speling',suggestions:[],editable:true}),
        window.attack.invoke('window:toggle','pin'),
        window.attack.invoke('files:recent'),
        window.attack.invoke('files:checkDisk',{id:'foreign',baseline:'x'}),
        window.attack.invoke('files:adoptDisk',{id:'foreign',baseline:'x',version:'y'}),
        window.attack.invoke('preferences:setAutosave',{mode:'timer',intervalSeconds:5,onSwitch:true}),
        window.attack.invoke('files:reopenClosed'),
        window.attack.invoke('files:listVersions','../outside'),
        window.attack.invoke('files:previewVersion',{id:'../outside',versionId:'../outside'}),
        window.attack.invoke('document:export', {}),
        window.attack.invoke('files:drop', ['C:/untrusted.md']),
        window.attack.invoke('files:takeLaunch'),
        window.attack.invoke('preferences:shortcuts',{}),
        window.attack.invoke('preferences:editor',{}),
        window.attack.invoke('application:licenses'),
        window.attack.invoke('image:action',{}),
        window.attack.invoke('image:upload',{}),
        window.attack.invoke('image:cancel'),
        window.attack.invoke('image:cancel-previews', 'untrusted'),
        window.attack.invoke('image:detect'),
        window.attack.invoke('files:openRecent', '../outside'),
        window.attack.invoke('files:clearRecent'),
        window.attack.invoke('folders:open'),
        window.attack.invoke('folders:read', { rootId: 'unknown', segments: [], filter: { mode: 'all' } }),
        window.attack.invoke('folders:openDocument', { rootId: 'unknown', segments: ['outside.md'] })
      ])`)) as Array<{ resolved: boolean; value?: { ok: boolean }; error?: string }>;
    } finally {
      hostile.destroy();
    }
  }, hostilePreload);
  expect(result).toHaveLength(34);
  expect(result[0]?.resolved && result[0]?.value?.ok).toBe(false);
  expect(result[1]?.resolved).toBe(false);
  expect(result[1]?.error).toMatch(/No handler registered/i);
  expect(result[2]?.resolved && result[2]?.value?.ok).toBe(false);
  expect(result[3]?.resolved && result[3]?.value?.ok).toBe(false);
  expect(result[4]?.resolved && result[4]?.value?.ok).toBe(false);
  for (const entry of result.slice(5)) expect(entry.resolved && entry.value?.ok).toBe(false);
});
