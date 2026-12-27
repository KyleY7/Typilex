import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type BrowserContext,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { CloseChoice } from '../../src/shared/contracts';

export interface EditorApplication {
  evaluate: ElectronApplication['evaluate'];
  context(): BrowserContext;
  close(): Promise<void>;
}

export interface RunningEditor {
  app: EditorApplication;
  page: Page;
  directory: string;
  launchStarted: number;
  readyObserved: number;
  executablePath: string | null;
  packaged: boolean;
  launchMetadata?: unknown;
  close(): Promise<void>;
}

// The runner's test trace does not export snapshots of CDP's persistent context.
// Callers disable runner tracing, then retain this explicit context on failure.
export async function finishDesktopTrace(editor: RunningEditor, info: TestInfo): Promise<void> {
  const failed = info.status !== info.expectedStatus;
  const path = failed ? info.outputPath('desktop-context-trace.zip') : undefined;
  await editor.app.context().tracing.stop({ path });
  if (path) await info.attach('desktop-context-trace', { path, contentType: 'application/zip' });
}

interface DialogScript {
  openPaths: string[];
  savePath: string | null;
  closeChoice: CloseChoice;
  saveDelayMs: number;
  saveInvocations: number;
  closeInvocations: number;
}

type TestGlobal = typeof globalThis & { __myeditorDialogs: DialogScript };

export const temporaryRoot = resolve('../../work/e2e');

export async function removeRunDirectory(directory: string): Promise<void> {
  const absolute = resolve(directory);
  const within = relative(temporaryRoot, absolute);
  if (
    !within ||
    within === '..' ||
    within.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) ||
    isAbsolute(within)
  ) {
    throw new Error(`Refusing to remove a directory outside the test root: ${absolute}`);
  }
  await rm(absolute, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export async function launchEditor(): Promise<RunningEditor> {
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'run-'));
  const profile = join(directory, 'profile');
  await mkdir(profile);
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  environment.NODE_ENV = 'production';
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.ELECTRON_RENDERER_URL;
  const executablePath = process.env.MYEDITOR_EXECUTABLE
    ? resolve(process.env.MYEDITOR_EXECUTABLE)
    : null;
  const launchStarted = performance.now();
  const app = await electron
    .launch({
      executablePath: executablePath ?? undefined,
      args: [
        ...(executablePath ? [] : [resolve('out/main/index.js')]),
        `--user-data-dir=${profile}`,
      ],
      env: environment,
      timeout: 30_000,
    })
    .catch(async (error: unknown) => {
      await removeRunDirectory(directory);
      throw error;
    });
  const page = await app.firstWindow();
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'true');
  await afterVisibleFrame(page);
  const readyObserved = performance.now();
  const packaged = await app.evaluate(({ app }) => app.isPackaged);
  expect(packaged).toBe(Boolean(executablePath));
  await initializeDialogs(app);
  return {
    app,
    page,
    directory,
    launchStarted,
    readyObserved,
    executablePath,
    packaged,
    launchMetadata: { method: 'playwright-electron-preload' },
    async close() {
      await setDialogs(app, { closeChoice: 'discard' }).catch(() => undefined);
      await app.close().catch(() => undefined);
      await removeRunDirectory(directory);
    },
  };
}

export async function initializeDialogs(app: EditorApplication): Promise<void> {
  await app.evaluate(({ dialog }) => {
    const state: DialogScript = {
      openPaths: [],
      savePath: null,
      closeChoice: 'cancel',
      saveDelayMs: 0,
      saveInvocations: 0,
      closeInvocations: 0,
    };
    (globalThis as TestGlobal).__myeditorDialogs = state;
    dialog.showOpenDialog = (async () => ({
      canceled: state.openPaths.length === 0,
      filePaths: [...state.openPaths],
    })) as typeof dialog.showOpenDialog;
    dialog.showSaveDialog = (async () => {
      state.saveInvocations += 1;
      if (state.saveDelayMs) await new Promise((done) => setTimeout(done, state.saveDelayMs));
      return { canceled: state.savePath === null, filePath: state.savePath ?? undefined };
    }) as typeof dialog.showSaveDialog;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      state.closeInvocations += 1;
      const options = args.at(-1) as { buttons?: string[]; cancelId?: number };
      const patterns = {
        save: /^(保存|Save)$/i,
        discard: /不保存|放弃|discard|don't save/i,
        cancel: /取消|cancel/i,
      };
      const response = options.buttons?.findIndex((label) =>
        patterns[state.closeChoice].test(label),
      );
      if (response === undefined || response < 0) {
        throw new Error(`No ${state.closeChoice} button in ${JSON.stringify(options.buttons)}`);
      }
      return { response, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
}

export async function setDialogs(
  app: EditorApplication,
  values: Partial<Pick<DialogScript, 'openPaths' | 'savePath' | 'closeChoice' | 'saveDelayMs'>>,
): Promise<void> {
  await app.evaluate((_electron, input) => {
    Object.assign((globalThis as TestGlobal).__myeditorDialogs, input);
  }, values);
}

export async function dialogCount(app: EditorApplication, kind: 'save' | 'close'): Promise<number> {
  return app.evaluate((_electron, input) => {
    const state = (globalThis as TestGlobal).__myeditorDialogs;
    return input === 'save' ? state.saveInvocations : state.closeInvocations;
  }, kind);
}

export async function afterVisibleFrame(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolveFrame) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()));
      }),
  );
}

export async function selectAllAndType(page: Page, text: string): Promise<void> {
  const editor = page.locator('.cm-content');
  await editor.click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  await page.keyboard.insertText(text);
}

export function activeTab(page: Page) {
  return page.getByRole('tab', { selected: true });
}

export async function expectDirty(page: Page, dirty: boolean): Promise<void> {
  await expect(activeTab(page)).toHaveAttribute('data-dirty', String(dirty));
}

export async function shortcut(page: Page, key: string): Promise<void> {
  await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+${key}`);
}
