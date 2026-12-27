import { test, expect } from '@playwright/test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { launchNativeEditor } from './native-electron';
import { temporaryRoot, removeRunDirectory, setDialogs, shortcut } from './electron-helpers';
import { editorSnapshot } from './m2-editor-fixture';

test('folder tree filters native hidden files, navigates by keyboard and retains existing editing history', async () => {
  test.setTimeout(120000);
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'm3-tree-')),
    folder = join(directory, '文档');
  await mkdir(join(folder, 'nested'), { recursive: true });
  for (const [name, text] of [
    ['alpha.md', '# Alpha'],
    ['note.txt', 'text'],
    ['.dot.md', 'dot'],
    ['系统隐藏.md', 'hidden'],
    ['nested/beta.md', '# Beta'],
  ])
    await writeFile(join(folder, name), text);
  if (process.platform === 'win32')
    await promisify(execFile)('attrib.exe', ['+h', join(folder, '系统隐藏.md')], {
      windowsHide: true,
    });
  const running = await launchNativeEditor();
  try {
    const { app, page } = running;
    await page.getByRole('button', { name: '文件树', exact: true }).click();
    await setDialogs(app, { openPaths: [folder] });
    await page.getByRole('button', { name: '打开文件夹', exact: true }).click();
    const tree = page.getByRole('tree', { name: '文件夹内容' });
    await expect(tree.getByRole('treeitem', { name: 'alpha.md', exact: true })).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: '.dot.md', exact: true })).toHaveCount(0);
    if (process.platform === 'win32')
      await expect(tree.getByRole('treeitem', { name: '系统隐藏.md', exact: true })).toHaveCount(0);
    await page.getByLabel('文件树过滤', { exact: true }).selectOption('all');
    await expect(tree.getByRole('treeitem', { name: '.dot.md', exact: true })).toBeVisible();
    await expect(tree.getByRole('treeitem', { name: '系统隐藏.md', exact: true })).toBeVisible();
    await page.getByLabel('文件树过滤', { exact: true }).selectOption('glob');
    await page.getByLabel('文件 glob', { exact: true }).fill('**/*.md');
    await expect(tree.getByRole('treeitem', { name: 'note.txt', exact: true })).toHaveCount(0);
    await tree.focus();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await expect(tree.getByRole('treeitem', { name: 'beta.md', exact: true })).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(tree.getByRole('treeitem', { name: 'beta.md', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.keyboard.press('Enter');
    await expect(page.getByRole('tab', { selected: true })).toHaveText('beta.md');
    await shortcut(page, 'End');
    await page.keyboard.insertText('!');
    const before = await editorSnapshot(page),
      count = await page.getByRole('tab').count();
    await tree.getByRole('treeitem', { name: 'alpha.md', exact: true }).click();
    await expect(page.getByRole('tab', { selected: true })).toHaveText('alpha.md');
    await tree.getByRole('treeitem', { name: 'beta.md', exact: true }).click();
    await expect(page.getByRole('tab', { selected: true })).toHaveText('beta.md •');
    await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'true');
    await expect(page.getByRole('tab')).toHaveCount(count + 1);
    expect(await editorSnapshot(page)).toEqual(before);
    await shortcut(page, 'z');
    expect((await editorSnapshot(page)).source).toBe('# Beta');
    await expect(page.getByRole('tab', { selected: true })).toHaveAttribute('data-dirty', 'false');
    await page.getByRole('button', { name: '夜间', exact: true }).click();
    await page.screenshot({ path: test.info().outputPath('file-tree-dark.png') });
    await page.getByRole('button', { name: '白天', exact: true }).click();
    await page.screenshot({ path: test.info().outputPath('file-tree-light.png') });
    await setDialogs(app, { openPaths: [] });
    await page.getByRole('button', { name: '打开文件夹', exact: true }).click();
    await expect(tree.getByRole('treeitem', { name: 'alpha.md', exact: true })).toBeVisible();
    const second = join(directory, 'Second folder 中文');
    await mkdir(second);
    await writeFile(join(second, 'fresh.md'), '# Fresh');
    await page.evaluate(() => {
      const observed = window as typeof window & {
        __folderMixes: string[][];
        __folderObserver: MutationObserver;
      };
      observed.__folderMixes = [];
      observed.__folderObserver = new MutationObserver(() => {
        if (
          document.querySelector('.file-browser-heading strong')?.textContent !==
          'Second folder 中文'
        )
          return;
        const names = [...document.querySelectorAll('.file-tree-name')].map(
          (item) => item.textContent ?? '',
        );
        if (names.some((name) => ['alpha.md', 'beta.md', 'nested', '系统隐藏.md'].includes(name)))
          observed.__folderMixes.push(names);
      });
      observed.__folderObserver.observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
      });
    });
    await setDialogs(app, { openPaths: [second] });
    await page.getByRole('button', { name: '打开文件夹', exact: true }).click();
    await expect(tree.getByRole('treeitem', { name: 'fresh.md', exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => {
        const observed = window as typeof window & {
          __folderMixes: string[][];
          __folderObserver: MutationObserver;
        };
        observed.__folderObserver.disconnect();
        return observed.__folderMixes;
      }),
    ).toEqual([]);
    await tree.getByRole('treeitem', { name: 'fresh.md', exact: true }).click();
    await expect(page.getByRole('tab', { selected: true })).toHaveText('fresh.md');
    expect((await editorSnapshot(page)).source).toBe('# Fresh');
  } finally {
    await running.close();
    await removeRunDirectory(directory);
  }
});

test('folder tree rejects path injection and revoked root capabilities through the real bridge', async () => {
  const running = await launchNativeEditor();
  try {
    const { app, page, directory } = running;
    const first = join(directory, 'first'),
      second = join(directory, 'second');
    await mkdir(first);
    await mkdir(second);
    await setDialogs(app, { openPaths: [first] });
    const root = await page.evaluate(() => window.desktop.openFolder());
    if (!root.ok || !root.value) throw Error('Folder was not granted');
    const id = root.value.id;
    const rejected = await page.evaluate(
      async (rootId) => [
        await window.desktop.pathAction({
          target: { entry: { rootId, segments: [] } },
          action: 'rename',
          name: 'other',
        }),
        await window.desktop.pathAction({
          target: { entry: { rootId, segments: ['..'] } },
          action: 'newFile',
          name: 'escape.md',
        }),
        await window.desktop.pathAction({
          target: { entry: { rootId, segments: [] } },
          action: 'newFile',
          name: '../escape.md',
        }),
      ],
      id,
    );
    expect(rejected.map((r) => r.ok)).toEqual([false, false, false]);
    expect(
      await page.evaluate(
        (rootId) => window.desktop.readFolder({ rootId, segments: [], filter: { mode: 'all' } }),
        id,
      ),
    ).toMatchObject({ ok: true, value: { entries: [] } });
    expect(
      await page.evaluate(
        (rootId) => window.desktop.openFolderDocument({ rootId, segments: ['..', 'outside.md'] }),
        id,
      ),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_FOLDER_REQUEST' } });
    await setDialogs(app, { openPaths: [second] });
    expect(await page.evaluate(() => window.desktop.openFolder())).toMatchObject({ ok: true });
    expect(
      await page.evaluate(
        (rootId) =>
          window.desktop.pathAction({
            target: { entry: { rootId, segments: [] } },
            action: 'newFolder',
            name: 'revoked',
          }),
        id,
      ),
    ).toMatchObject({ ok: false, error: { code: 'FOLDER_NOT_GRANTED' } });
    expect(
      await page.evaluate(
        (rootId) => window.desktop.readFolder({ rootId, segments: [], filter: { mode: 'all' } }),
        id,
      ),
    ).toMatchObject({ ok: false, error: { code: 'FOLDER_NOT_GRANTED' } });
  } finally {
    await running.close();
  }
});

test('folder tree virtualizes a large directory and makes its last item keyboard accessible', async () => {
  test.setTimeout(120000);
  const running = await launchNativeEditor();
  try {
    const { app, page, directory } = running,
      folder = join(directory, 'large');
    await mkdir(folder);
    await Promise.all(
      Array.from({ length: 1200 }, (_, index) =>
        writeFile(join(folder, `note-${String(index).padStart(4, '0')}.md`), `# ${index}`),
      ),
    );
    await page.getByRole('button', { name: '文件树', exact: true }).click();
    await setDialogs(app, { openPaths: [folder] });
    await page.getByRole('button', { name: '打开文件夹', exact: true }).click();
    const tree = page.getByRole('tree', { name: '文件夹内容' });
    await expect(tree.getByRole('treeitem').first()).toBeVisible();
    expect(await tree.getByRole('treeitem').count()).toBeLessThan(80);
    await tree.focus();
    await page.keyboard.press('End');
    const last = tree.getByRole('treeitem', { name: 'note-1199.md', exact: true });
    await expect(last).toBeVisible();
    await expect(last).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('tab', { selected: true })).toHaveText('note-1199.md');
    expect((await editorSnapshot(page)).source).toBe('# 1199');
    await tree.focus();
    await page.keyboard.press('Home');
    await expect(tree.getByRole('treeitem', { name: 'note-0000.md', exact: true })).toBeVisible();
  } finally {
    await running.close();
  }
});
