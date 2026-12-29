import { test as base, expect, type Page } from '@playwright/test';
import { launchNativeEditor } from './native-electron';
import { finishDesktopTrace, type RunningEditor } from './electron-helpers';

export { expect };
export async function openEditingTools({ editor: { page } }: { editor: RunningEditor }) {
  await page.getByRole('button', { name: '编辑工具', exact: true }).click();
  await page.locator('.cm-content').focus();
}
// Native menu dispatch and HTML drag both require the OS window to own focus.
export async function focusDocumentWindow(editor: RunningEditor) {
  await editor.page.bringToFront();
  await expect
    .poll(() =>
      editor.app.evaluate(({ BrowserWindow }) => {
        const targets = BrowserWindow.getAllWindows().filter(
          (win) => win.isVisible() && win.webContents.getURL().startsWith('myeditor://app/w/'),
        );
        if (targets.length !== 1) return false;
        const target = targets[0];
        if (!target.isFocused()) target.focus();
        return target === BrowserWindow.getFocusedWindow();
      }),
    )
    .toBe(true);
  await expect.poll(() => editor.page.evaluate(() => document.hasFocus())).toBe(true);
}
export const test = base.extend<{ editor: RunningEditor }>({
  // eslint-disable-next-line no-empty-pattern
  editor: async ({}, use, info) => {
    const editor = await launchNativeEditor();
    const errors: string[] = [];
    editor.page.on('pageerror', (error) => errors.push(error.message));
    editor.page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await editor.app.context().tracing.start({ screenshots: true, snapshots: true, sources: true });
    try {
      await use(editor);
    } finally {
      try {
        if (!editor.page.isClosed())
          await editor.page.screenshot({ path: info.outputPath('editor.png') });
        if (errors.length) {
          await info.attach('renderer-errors', {
            body: JSON.stringify(errors),
            contentType: 'application/json',
          });
          const path = info.outputPath('runtime-error-trace.zip');
          await editor.app.context().tracing.stop({ path });
          await info.attach('runtime-error-trace', { path, contentType: 'application/zip' });
        } else await finishDesktopTrace(editor, info);
        expect(errors).toEqual([]);
      } finally {
        await editor.close();
      }
    }
  },
});
/** Read-only observation of CM's one source document, never a mutation backdoor. */
export async function editorSnapshot(page: Page) {
  return page.locator('.cm-content').evaluate((element) => {
    const state = (
      element as HTMLElement & {
        cmTile?: {
          root?: {
            view?: {
              state: {
                doc: { toString(): string };
                selection: { ranges: Array<{ anchor: number; head: number }> };
              };
            };
          };
        };
      }
    ).cmTile?.root?.view?.state;
    if (!state) throw new Error('CodeMirror state unavailable');
    return {
      source: state.doc.toString(),
      ranges: state.selection.ranges.map(({ anchor, head }) => ({ anchor, head })),
    };
  });
}
