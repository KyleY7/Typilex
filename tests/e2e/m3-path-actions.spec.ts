import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { activeTab, shortcut, setDialogs, selectAllAndType } from './electron-helpers';
import { mkdir, writeFile, readFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunningEditor } from './electron-helpers';

test.use({ trace: 'off' });
async function folder(editor: RunningEditor, root: string) {
  await setDialogs(editor.app, { openPaths: [root] });
  await editor.page.getByRole('button', { name: '文件树', exact: true }).click();
  await editor.page.getByRole('button', { name: '打开文件夹', exact: true }).click();
  const tree = editor.page.getByRole('tree', { name: '文件夹内容' });
  await expect(tree).toBeVisible();
  await expect(tree).toHaveAttribute('aria-busy', 'false');
  return tree;
}
test('create, rename, reject collisions, move an unsaved file and retain its exact version lineage', async ({
  editor,
}, info) => {
  const { app, page, directory } = editor;
  const root = join(directory, 'work'),
    destination = join(directory, 'destination');
  await mkdir(root);
  await mkdir(destination);
  await writeFile(join(root, 'exists.md'), 'other');
  const tree = await folder(editor, root);
  const input = page.getByRole('textbox', { name: '名称', exact: true });
  const item = (name: string) => tree.getByRole('treeitem', { name, exact: true });
  await expect(item('exists.md')).toBeVisible();
  await tree.focus();
  await page.keyboard.press('Shift+Insert');
  await input.fill('项目');
  await input.press('Enter');
  await expect(item('项目')).toBeVisible();
  await tree.focus();
  await page.keyboard.press('End');
  await page.keyboard.press('Insert');
  await input.fill('草稿');
  await input.press('Enter');
  await expect(activeTab(page)).toHaveText('草稿.md');
  const id = (await activeTab(page).getAttribute('data-document-id'))!;
  await selectAllAndType(page, '第一版');
  await shortcut(page, 's');
  await expect(activeTab(page)).toHaveAttribute('data-dirty', 'false');
  await selectAllAndType(page, '第二版');
  await shortcut(page, 's');
  await expect(activeTab(page)).toHaveAttribute('data-dirty', 'false');
  await page.keyboard.insertText('未保存');
  await page.keyboard.press('Shift+ArrowLeft');
  const before = await editorSnapshot(page);
  await item('草稿.md').click();
  await tree.focus();
  await page.keyboard.press('F2');
  await expect(input).toHaveValue('草稿.md');
  await input.fill('exists.md');
  await input.press('Enter');
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('目标已经存在');
  await page.screenshot({ path: info.outputPath('rename-collision.png') });
  await input.fill('新名称.md');
  await input.press('Enter');
  await expect(activeTab(page)).toHaveText('新名称.md •');
  await expect(activeTab(page)).toHaveAttribute('data-document-id', id);
  expect(await readFile(join(root, 'exists.md'), 'utf8')).toBe('other');
  expect(await readFile(join(root, '新名称.md'), 'utf8')).toBe('第二版');
  expect(await editorSnapshot(page)).toEqual(before);
  await setDialogs(app, { openPaths: [destination] });
  const move = await page.evaluate(
    (id) => window.desktop.pathAction({ target: { documentId: id }, action: 'move' }),
    id,
  );
  expect(move.ok).toBe(true);
  const next = join(destination, '新名称.md');
  await expect(activeTab(page)).toHaveAttribute('title', next);
  expect(await editorSnapshot(page)).toEqual(before);
  await expect(access(join(root, '新名称.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  await page.locator('.cm-content').focus();
  await shortcut(page, 'z');
  expect((await editorSnapshot(page)).source).toBe('第二版');
  await shortcut(page, 'Shift+Z');
  await shortcut(page, 's');
  await expect(activeTab(page)).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(next, 'utf8')).toBe(before.source);
  const versions = await page.evaluate((id) => window.desktop.listVersions(id), id);
  expect(versions.ok && versions.value.entries.length).toBe(3);
  if (!versions.ok) throw Error('versions');
  const versionId = versions.value.entries[1].id;
  const old = await page.evaluate(
    ({ id, versionId }) => window.desktop.previewVersion({ id, versionId }),
    { id, versionId },
  );
  expect(old.ok && old.value.text).toBe('第一版');
  const recent = await page.evaluate(() => window.desktop.recentFiles());
  expect(recent.ok && recent.value.map((r) => r.path)).toEqual([next]);
});

test('tree context menu, copy and reveal target a granted entry, directory trash requires explicit native confirmation', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const root = join(directory, 'trash-test'),
    child = join(root, 'nested');
  await mkdir(child, { recursive: true });
  await writeFile(join(child, 'dummy.md'), 'temporary test fixture');
  const tree = await folder(editor, root);
  const nested = tree.getByRole('treeitem', { name: 'nested', exact: true });
  await expect(nested).toBeVisible();
  await app.evaluate(({ Menu, shell, clipboard }) => {
    const api = globalThis as typeof globalThis & { actions: string[] };
    api.actions = [];
    clipboard.writeText = async (file) => {
      api.actions.push('copy ' + file);
    };
    shell.showItemInFolder = (file) => {
      api.actions.push('show ' + file);
    };
    Menu.prototype.popup = function (options) {
      const item = this.items.find(
        (i) => i.label === (process.platform === 'darwin' ? '在访达中显示' : '在文件管理器中显示'),
      );
      if (!item) throw Error('Missing reveal action');
      item.click(undefined, options?.window, {});
      options?.callback?.();
    };
  });
  await nested.click({ button: 'right' });
  await tree.focus();
  await page.keyboard.press('Control+Shift+C');
  const actions = () =>
    app.evaluate(() => (globalThis as typeof globalThis & { actions: string[] }).actions);
  await expect.poll(actions).toEqual(['show ' + child, 'copy ' + child]);
  await tree.focus();
  await page.keyboard.press('Delete');
  await expect
    .poll(() =>
      app.evaluate(
        () =>
          (globalThis as typeof globalThis & { __myeditorDialogs: { closeInvocations: number } })
            .__myeditorDialogs.closeInvocations,
      ),
    )
    .toBe(1);
  expect(await readFile(join(child, 'dummy.md'), 'utf8')).toBe('temporary test fixture');
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const options = args.at(-1) as {
        message: string;
        cancelId: number;
        defaultId: number;
        buttons: string[];
      };
      if (
        !options.message.includes('所有内容') ||
        options.cancelId !== 0 ||
        options.defaultId !== 0 ||
        options.buttons[1] !== '移到回收站'
      )
        throw Error('Missing directory confirmation');
      return { response: 1, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
  await tree.focus();
  await page.keyboard.press('Delete');
  await expect(nested).toHaveCount(0);
  await expect(access(child)).rejects.toMatchObject({ code: 'ENOENT' });
  await access(root);
});

test('renaming a parent directory updates detached dirty tabs and their watchers without granting the source window ownership', async ({
  editor,
}) => {
  const { page, directory } = editor;
  const root = join(directory, 'workspace'),
    sub = join(root, 'before');
  await mkdir(sub, { recursive: true });
  const old = join(sub, 'a.md'),
    next = join(root, 'after', 'a.md');
  await writeFile(old, 'original');
  await selectAllAndType(page, '原窗口草稿');
  const tree = await folder(editor, root);
  await tree.getByRole('treeitem', { name: 'before', exact: true }).click();
  await tree.getByRole('treeitem', { name: 'a.md', exact: true }).click();
  await expect(activeTab(page)).toHaveText('a.md');
  await selectAllAndType(page, 'unsaved edit');
  const id = (await activeTab(page).getAttribute('data-document-id'))!;
  const pending = page.context().waitForEvent('page', { timeout: 12000 });
  await page.locator('.tab-group.active .tab-detach').click();
  const target = await pending;
  await expect(activeTab(target)).toHaveAttribute('data-document-id', id);
  await expect(activeTab(page)).toHaveText('未命名 •');
  expect(
    await page.evaluate(
      (documentId) =>
        window.desktop.pathAction({
          target: { documentId },
          action: 'rename',
          name: 'forbidden.md',
        }),
      id,
    ),
  ).toMatchObject({ ok: false });
  await page.bringToFront();
  await tree.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('F2');
  const input = page.getByRole('textbox', { name: '名称', exact: true });
  await expect(input).toHaveValue('before');
  await input.fill('after');
  await input.press('Enter');
  await expect(activeTab(target)).toHaveAttribute('title', next);
  await expect(activeTab(target)).toHaveAttribute('data-dirty', 'true');
  expect((await editorSnapshot(target)).source).toBe('unsaved edit');
  expect(await readFile(next, 'utf8')).toBe('original');
  await target.bringToFront();
  await target.locator('.cm-content').focus();
  await shortcut(target, 's');
  await expect(activeTab(target)).toHaveAttribute('data-dirty', 'false');
  expect(await readFile(next, 'utf8')).toBe('unsaved edit');
  await expect(access(old)).rejects.toMatchObject({ code: 'ENOENT' });
  await writeFile(next, 'external edit');
  await expect.poll(async () => (await editorSnapshot(target)).source).toBe('external edit');
  expect((await editorSnapshot(page)).source).toBe('原窗口草稿');
  expect(page.context().pages()).toContain(target);
});
