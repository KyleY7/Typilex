import { test, expect } from '@playwright/test';
import { mkdir, mkdtemp, readFile, writeFile, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { launchNativeEditor } from './native-electron';
import { editorSnapshot } from './m2-editor-fixture';
import {
  temporaryRoot,
  removeRunDirectory,
  selectAllAndType,
  shortcut,
  setDialogs,
  activeTab,
} from './electron-helpers';
import type { EditorSnapshot } from '../../src/shared/recovery';

test.use({ trace: 'off' });
test('external Windows process-tree termination restores durable drafts twice, preserving selections, source and mixed EOL', async () => {
  const info = test.info();
  test.skip(process.platform !== 'win32', 'Windows process-tree termination');
  test.setTimeout(120000);
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'draft-'));
  const profile = join(directory, 'profile'),
    folder = join(profile, 'recovery');
  const file = join(directory, '已有.md'),
    raw = '\uFEFF首行\r\n正文\n末尾';
  await writeFile(file, raw);
  const damaged = randomUUID() + '.json';
  const snapshots = async () =>
    Promise.all(
      (await readdir(folder))
        .filter((name) => name.endsWith('.json') && name !== 'session.json' && name !== damaged)
        .map(async (name) => {
          const value = JSON.parse(await readFile(join(folder, name), 'utf8')) as {
            record: { snapshot: EditorSnapshot; metadata: { path: string | null } };
            sha256: string;
          };
          expect(createHash('sha256').update(JSON.stringify(value.record)).digest('hex')).toEqual(
            value.sha256,
          );
          return value;
        }),
    );
  let editor = await launchNativeEditor({ profile });
  try {
    const first = editor.page;
    await selectAllAndType(first, '临时草稿 😀\n第二行');
    await first.keyboard.press('Shift+ArrowLeft');
    const untitled = await editorSnapshot(first);
    await setDialogs(editor.app, { openPaths: [file] });
    await shortcut(first, 'o');
    await expect(activeTab(first)).toHaveText('已有.md');
    await shortcut(first, '/');
    await shortcut(first, 'End');
    await first.keyboard.insertText('新内容');
    await first.keyboard.press('Shift+ArrowLeft');
    await first.getByRole('combobox', { name: '转换全文换行方式' }).selectOption('LF');
    const named = await editorSnapshot(first);
    const transferred = first.context().waitForEvent('page');
    await first.locator('.tab-group.active .tab-detach').click();
    const target = await transferred;
    await expect(activeTab(target)).toHaveText('已有.md •');
    await expect(activeTab(first)).toHaveText('未命名 •');
    await expect(target.locator('[data-ready="true"]')).toBeVisible();
    expect(await editorSnapshot(target)).toEqual(named);
    await expect
      .poll(async () => (await snapshots()).map((s) => s.record.snapshot.text).sort(), {
        timeout: 13000,
      })
      .toEqual([named.source, untitled.source].sort());

    await expect
      .poll(
        async () =>
          (await snapshots()).find((s) => s.record.metadata.path === file)?.record.snapshot
            .ownershipEpoch,
        { timeout: 12000 },
      )
      .toBe(1);
    const initial = await snapshots();
    const onDisk = initial.find((s) => s.record.metadata.path === file)!.record.snapshot;
    expect(onDisk.defaultLineEnding).toBe('LF');
    expect(onDisk.newlines.map((entry) => entry.ending)).toEqual(['LF', 'LF']);
    await target.locator('.cm-content').focus();
    await target.keyboard.press('ArrowRight');
    await target.keyboard.insertText('尚未采样');
    const pid = await editor.crashTree();
    await editor.close();
    expect(await snapshots()).toEqual(initial);
    await writeFile(join(folder, '.state-' + randomUUID() + '.tmp'), '{');
    await writeFile(join(folder, damaged), JSON.stringify({ ...initial[0], sha256: 'wrong' }));
    editor = await launchNativeEditor({ profile });
    const second = editor.page;
    const dialog = second.getByRole('dialog', { name: '恢复未保存的文档' });
    await expect(dialog.getByRole('alert')).toContainText('2 份');
    await dialog.getByText('稍后', { exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await editor.app.evaluate(({ Menu, BrowserWindow }) => {
      const item = Menu.getApplicationMenu()
        ?.items.flatMap((i) => i.submenu?.items ?? [])
        .find((i) => i.label === '恢复未保存的文档…');
      if (!item) throw Error('missing menu');
      item.click(undefined, BrowserWindow.getAllWindows()[0], {});
    });
    for (const [name, expected] of [
      ['未命名', untitled],
      ['已有.md', named],
    ] as const) {
      await dialog.locator('nav').getByText(name, { exact: true }).click();
      await expect(dialog.locator('pre')).toHaveText(expected.source);
      await dialog.getByRole('button', { name: '恢复草稿' }).click();
      await expect.poll(() => editorSnapshot(second)).toEqual(expected);
      await expect(activeTab(second)).toHaveAttribute('data-dirty', 'true');
    }
    await second.locator('.cm-content').focus();
    await shortcut(second, 'z');
    await expect(second.locator('.status-choice').first()).toHaveText(/^CRLF/);
    expect((await editorSnapshot(second)).source).toBe(named.source);
    await shortcut(second, 'z');
    await expect.poll(async () => (await editorSnapshot(second)).source).toBe('首行\n正文\n末尾');
    await shortcut(second, 'Shift+Z');
    await expect.poll(async () => (await editorSnapshot(second)).source).toBe(named.source);
    await shortcut(second, 'End');
    await second.keyboard.insertText('再次恢复');
    const updated = await editorSnapshot(second);
    await expect
      .poll(
        async () => (await snapshots()).some((s) => s.record.snapshot.text === updated.source),
        { timeout: 13000 },
      )
      .toBe(true);
    const pid2 = await editor.crashTree();
    await editor.close();
    expect(await readFile(file, 'utf8')).toBe(raw);
    await rename(file, file + '.moved');
    editor = await launchNativeEditor({ profile });
    const third = editor.page;
    const panel = third.getByRole('dialog');
    await panel.locator('nav').getByText('未命名', { exact: true }).click();
    await expect(panel.locator('pre')).toHaveText(untitled.source);
    await panel.getByRole('button', { name: '丢弃', exact: true }).click();
    await panel.getByRole('button', { name: '确认丢弃' }).click();
    await expect(panel.locator('pre')).toHaveText(updated.source);
    await expect(panel).toContainText('找不到原文件');
    await panel.getByRole('button', { name: '恢复草稿' }).click();
    await expect(activeTab(third)).toContainText('未命名');
    expect(await editorSnapshot(third)).toEqual(updated);
    const copy = join(directory, 'recovered.md');
    await setDialogs(editor.app, { savePath: copy });
    await shortcut(third, 's');
    await expect(activeTab(third)).toHaveAttribute('data-dirty', 'false');
    expect(await readFile(copy, 'utf8')).toBe(raw + '新内容再次恢复');
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(file + '.moved', 'utf8')).toBe(raw);
    expect(await readdir(folder)).toHaveLength(3);
    expect(await readFile(join(folder, damaged), 'utf8')).toEqual(
      JSON.stringify({ ...initial[0], sha256: 'wrong' }),
    );
    await editor.app.evaluate(({ BrowserWindow }) => {
      setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 100);
    });
    await expect.poll(async () => (await readdir(folder)).includes('session.json')).toBe(false);
    await writeFile(
      info.outputPath('recovery-proof.json'),
      JSON.stringify({ pid, pid2, initial, updated }, null, 2),
    );
  } finally {
    await editor.close();
    await removeRunDirectory(directory);
  }
});
