import { test, expect } from '@playwright/test';
import { launchNativeEditor } from './native-electron';
import { selectAllAndType, temporaryRoot, removeRunDirectory } from './electron-helpers';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

test('cold CLI, second process with relative paths, deferred open and OS file events', async () => {
  test.setTimeout(90000);
  await mkdir(temporaryRoot, { recursive: true });
  const dir = await mkdtemp(join(temporaryRoot, 'CLI 测试 '));
  let editor: Awaited<ReturnType<typeof launchNativeEditor>> | undefined;
  try {
    const profile = join(dir, 'profile');
    const folder = join(dir, '新 文件夹');
    await mkdir(folder);
    const names = ['第一 篇.md', '另一个.markdown', 'third.md', '来自系统.md'];
    for (const name of names) await writeFile(join(dir, name), 'text ' + name);
    await writeFile(join(folder, '目录内容.md'), 'folder');
    editor = await launchNativeEditor({ profile, paths: [join(dir, names[0]!), folder] });
    const { page, app } = editor;
    const tabs = page.locator('.tab-strip [role=tab]');
    await expect(tabs).toHaveCount(1);
    await expect(page.locator('.cm-content')).toContainText('text 第一 篇.md');
    await expect(page.getByText('目录内容.md', { exact: true })).toBeVisible();
    await selectAllAndType(page, 'keep unsaved');
    const binary = process.env.MYEDITOR_EXECUTABLE;
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const second = (...args: string[]) =>
      promisify(execFile)(
        binary ? resolve(binary) : (createRequire(resolve('package.json'))('electron') as string),
        [...(binary ? [] : [resolve('out/main/index.js')]), '--user-data-dir=' + profile, ...args],
        { cwd: dir, env, timeout: 15000, windowsHide: true },
      );
    await page.locator('.appearance-label').click();
    await second(names[1]!, names[2]!, names[2]!, 'missing.md');
    await expect(tabs).toHaveCount(1);
    await page.locator('.theme-dialog').getByText('取消', { exact: true }).click();
    await expect(tabs).toHaveCount(3);
    await expect(page.locator('.notice')).toContainText('missing.md');
    await expect(page.locator('.cm-content')).toContainText('text third.md');
    await second(names[0]!);
    await expect(page.locator('.cm-content')).toContainText('keep unsaved');
    await expect(tabs).toHaveCount(3);
    await app.evaluate(
      ({ app }, file) => {
        app.emit('open-file', { preventDefault() {} } as Electron.Event, file);
      },
      join(dir, names[3]!),
    );
    await expect(tabs).toHaveCount(4);
    await expect(page.locator('.cm-content')).toContainText('text 来自系统.md');
    await tabs.first().click();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.locator('.cm-content')).toContainText('text 第一 篇.md');
  } finally {
    await editor?.close();
    await removeRunDirectory(dir);
  }
});
