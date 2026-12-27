import { test, expect } from '@playwright/test';
import { mkdir, mkdtemp, writeFile, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { launchNativeEditor } from './native-electron';
import { temporaryRoot, removeRunDirectory, setDialogs, shortcut } from './electron-helpers';
import { editorSnapshot } from './m2-editor-fixture';

test('legacy recent migration preserves capabilities and original bytes, and never reimports after clearing', async () => {
  test.setTimeout(120000);
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'm3-state-migration-')),
    profile = join(directory, 'profile'),
    legacy = join(profile, 'session', 'recent.json'),
    file = join(directory, '旧目录.md'),
    id = '11111111-1111-1111-1111-111111111111';
  const bytes = JSON.stringify({
    schema: 1,
    entries: [{ id, path: file, lastOpened: 1, encoding: 'utf8' }],
  });
  await mkdir(join(profile, 'session'), { recursive: true });
  await writeFile(legacy, bytes);
  await writeFile(file, '# 迁移保留');
  let running: Awaited<ReturnType<typeof launchNativeEditor>> | undefined;
  try {
    running = await launchNativeEditor({ profile });
    let page = running.page;
    await shortcut(page, 'p');
    await page.getByRole('combobox', { name: '搜索文件名或路径' }).fill('旧目录');
    await expect(
      page.getByRole('listbox', { name: '文件匹配结果' }).getByRole('option'),
    ).toHaveCount(1);
    expect(JSON.parse(await readFile(join(profile, 'state.json'), 'utf8')).recentFiles[0].id).toBe(
      id,
    );
    expect(await readFile(legacy, 'utf8')).toBe(bytes);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('tab', { selected: true })).toHaveText('旧目录.md');
    expect((await editorSnapshot(page)).source).toBe('# 迁移保留');
    await shortcut(page, 'w');
    await shortcut(page, 'p');
    await page.getByRole('button', { name: '清空最近文件', exact: true }).click();
    await expect(page.getByRole('combobox', { name: '搜索文件名或路径' })).toBeFocused();
    await running.close();
    running = await launchNativeEditor({ profile });
    page = running.page;
    await shortcut(page, 'p');
    await page.getByRole('combobox', { name: '搜索文件名或路径' }).fill('旧目录');
    await expect(
      page.getByRole('listbox', { name: '文件匹配结果' }).getByRole('option'),
    ).toHaveCount(0);
    expect(JSON.parse(await readFile(join(profile, 'state.json'), 'utf8')).recentFiles).toEqual([]);
    expect(await readFile(legacy, 'utf8')).toBe(bytes);
  } finally {
    await running?.close();
    await removeRunDirectory(directory);
  }
});

test('a corrupt recent state requires confirmed backup and reset, then works after restart', async () => {
  test.setTimeout(120000);
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'm3-recent-corrupt-')),
    profile = join(directory, 'profile'),
    catalog = join(profile, 'state.json'),
    file = join(directory, '恢复.md');
  await mkdir(profile, { recursive: true });
  await writeFile(catalog, '{"schema":1,');
  await writeFile(file, '# restored');
  let running: Awaited<ReturnType<typeof launchNativeEditor>> | undefined;
  try {
    running = await launchNativeEditor({ profile });
    const app = running.app;
    let page = running.page;
    await shortcut(page, 'p');
    const picker = page.getByRole('dialog', { name: '快速打开' });
    await expect(picker.getByRole('alert')).toContainText('损坏');
    await expect(picker.getByRole('button', { name: '清空最近文件', exact: true })).toBeEnabled();
    expect(await readFile(catalog, 'utf8')).toBe('{"schema":1,');
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async (...args: unknown[]) => {
        const options = args.at(-1) as { message?: string; defaultId?: number; cancelId?: number };
        if (
          options.message !== '应用状态文件已损坏' ||
          options.defaultId !== 1 ||
          options.cancelId !== 1
        )
          throw Error('Unexpected reset dialog');
        return { response: 1, checkboxChecked: false };
      };
    });
    await picker.getByRole('button', { name: '清空最近文件', exact: true }).click();
    await expect(picker.getByRole('combobox', { name: '搜索文件名或路径' })).toBeFocused();
    await expect(picker.getByRole('alert')).toContainText('损坏');
    expect(await readFile(catalog, 'utf8')).toBe('{"schema":1,');
    expect(
      (await readdir(profile)).filter((name) => name.startsWith('state.json.corrupt-')),
    ).toEqual([]);
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    await picker.getByRole('button', { name: '清空最近文件', exact: true }).click();
    await expect(picker.getByRole('alert')).toHaveCount(0);
    expect(JSON.parse(await readFile(catalog, 'utf8')).recentFiles).toEqual([]);
    const backups = (await readdir(profile)).filter((name) =>
      name.startsWith('state.json.corrupt-'),
    );
    expect(backups).toHaveLength(1);
    expect(await readFile(join(profile, backups[0]), 'utf8')).toBe('{"schema":1,');
    await expect(picker.getByRole('combobox', { name: '搜索文件名或路径' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await setDialogs(app, { openPaths: [file] });
    await shortcut(page, 'o');
    await expect(page.getByRole('tab', { selected: true })).toHaveText('恢复.md');
    await running.close();
    running = await launchNativeEditor({ profile });
    page = running.page;
    await shortcut(page, 'p');
    await page.getByRole('combobox', { name: '搜索文件名或路径' }).fill('恢复');
    await expect(
      page.getByRole('listbox', { name: '文件匹配结果' }).getByRole('option'),
    ).toHaveCount(1);
  } finally {
    await running?.close();
    await removeRunDirectory(directory);
  }
});

test('recent reopen remembers explicitly selected Windows-1252 encoding and retains real legacy bytes', async () => {
  test.setTimeout(120000);
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'm3-recent-encoding-')),
    profile = join(directory, 'profile'),
    file = join(directory, 'café.md'),
    bytes = Buffer.from([0xe9]);
  await writeFile(file, bytes);
  let running: Awaited<ReturnType<typeof launchNativeEditor>> | undefined;
  try {
    running = await launchNativeEditor({ profile });
    let { page, app } = running;
    await setDialogs(app, { openPaths: [file] });
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async (...args: unknown[]) => {
        const options = args.at(-1) as { buttons?: string[] };
        if (!options.buttons?.includes('Windows-1252')) throw Error('Unexpected dialog');
        return { response: options.buttons.indexOf('Windows-1252'), checkboxChecked: false };
      };
    });
    await shortcut(page, 'o');
    await expect(page.getByRole('tab', { selected: true })).toHaveText('café.md');
    expect((await editorSnapshot(page)).source).toBe('é');
    const catalog = JSON.parse(await readFile(join(profile, 'state.json'), 'utf8'));
    expect(catalog.recentFiles[0].encoding).toBe('windows-1252');
    await running.close();
    running = await launchNativeEditor({ profile });
    ({ page, app } = running);
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => {
        throw Error('Recent reopen must use the remembered encoding');
      };
    });
    await shortcut(page, 'p');
    await page.getByRole('combobox', { name: '搜索文件名或路径' }).fill('café');
    await expect(
      page.getByRole('listbox', { name: '文件匹配结果' }).getByRole('option'),
    ).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('tab', { selected: true })).toHaveText('café.md');
    expect((await editorSnapshot(page)).source).toBe('é');
    await shortcut(page, 's');
    expect(await readFile(file)).toEqual(bytes);
  } finally {
    await running?.close();
    await removeRunDirectory(directory);
  }
});

test('quick open keeps live document history, persists recent capabilities across restart and revokes cleared IDs', async () => {
  const info = test.info();
  test.setTimeout(120000);
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'm3-recent-')),
    profile = join(directory, 'profile'),
    file = join(directory, '写作 笔记.md');
  const original = '# 笔记\r\n\r\n正文';
  await writeFile(file, Buffer.from('\uFEFF' + original));
  let running: Awaited<ReturnType<typeof launchNativeEditor>> | undefined;
  try {
    running = await launchNativeEditor({ profile });
    let { app, page } = running;
    await setDialogs(app, { openPaths: [file] });
    await shortcut(page, 'o');
    await expect(page.getByRole('tab', { selected: true })).toHaveText('写作 笔记.md');
    await shortcut(page, 'End');
    await page.keyboard.insertText('!');
    const before = await editorSnapshot(page),
      count = await page.getByRole('tab').count();
    await shortcut(page, 'p');
    await expect(page.getByRole('dialog', { name: '快速打开' })).toBeVisible();
    await page.getByRole('combobox', { name: '搜索文件名或路径' }).fill('笔记');
    await expect(
      page.getByRole('listbox', { name: '文件匹配结果' }).getByRole('option'),
    ).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: '快速打开' })).toHaveCount(0);
    expect(await editorSnapshot(page)).toEqual(before);
    await expect(page.getByRole('tab')).toHaveCount(count);
    await shortcut(page, 'z');
    expect((await editorSnapshot(page)).source).toBe(original.replaceAll('\r\n', '\n'));
    await shortcut(page, 's');
    await shortcut(page, 'w');
    const entries = JSON.parse(await readFile(join(profile, 'state.json'), 'utf8')).recentFiles;
    expect(entries).toHaveLength(1);
    const id = entries[0].id;
    expect(entries[0].path).toBe(file);
    const denied = await page.evaluate(() =>
      window.desktop.openRecent('C:\\arbitrary-renderer-path.md'),
    );
    expect(denied).toMatchObject({ ok: false, error: { code: 'RECENT_NOT_FOUND' } });
    await running.close();
    running = await launchNativeEditor({ profile });
    ({ app, page } = running);
    await shortcut(page, 'p');
    await page.getByRole('combobox', { name: '搜索文件名或路径' }).fill('写作');
    await expect(
      page.getByRole('listbox', { name: '文件匹配结果' }).getByRole('option'),
    ).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('quick-open-light.png') });
    await page.keyboard.press('Enter');
    await expect(page.getByRole('tab', { selected: true })).toHaveText('写作 笔记.md');
    expect((await editorSnapshot(page)).source).toBe(original.replaceAll('\r\n', '\n'));
    expect(await readFile(file)).toEqual(Buffer.from('\uFEFF' + original));
    await page.getByRole('button', { name: '夜间', exact: true }).click();
    await shortcut(page, 'p');
    await page.screenshot({ path: info.outputPath('quick-open-dark.png') });
    await page.getByRole('button', { name: '清空最近文件', exact: true }).click();
    await expect
      .poll(async () => ({
        entries: JSON.parse(await readFile(join(profile, 'state.json'), 'utf8')).recentFiles.length,
        errors: await page
          .getByRole('dialog', { name: '快速打开' })
          .getByRole('alert')
          .allTextContents(),
      }))
      .toEqual({ entries: 0, errors: [] });
    expect(await page.evaluate((id) => window.desktop.openRecent(id), id)).toMatchObject({
      ok: false,
      error: { code: 'RECENT_NOT_FOUND' },
    });
    await page.keyboard.press('Escape');
    await running.close();
    running = await launchNativeEditor({ profile });
    page = running.page;
    await shortcut(page, 'p');
    await page.getByRole('combobox', { name: '搜索文件名或路径' }).fill('笔记');
    await expect(
      page.getByRole('listbox', { name: '文件匹配结果' }).getByRole('option'),
    ).toHaveCount(0);
  } catch (error) {
    if (running) {
      await running.page
        .screenshot({ path: info.outputPath('quick-open-failure.png') })
        .catch(() => undefined);
      await info.attach('recent-failure-state', {
        body: JSON.stringify({
          picker: await running.page
            .locator('.quick-open')
            .innerText()
            .catch(() => null),
          catalog: await readFile(join(profile, 'state.json'), 'utf8').catch(() => null),
        }),
        contentType: 'application/json',
      });
    }
    throw error;
  } finally {
    await running?.close();
    await removeRunDirectory(directory);
  }
});
