import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { selectAllAndType, shortcut } from './electron-helpers';
test.use({ trace: 'off' });
test('real offline spellchecker provides corrections and persists an explicitly added word', async ({
  editor: { app, page },
}) => {
  test.skip(process.platform === 'darwin', 'macOS uses the native system dictionary');
  await selectAllAndType(page, 'hello helllo typilexzz');
  await page.getByRole('button', { name: '视图设置' }).click();
  await page.getByRole('button', { name: '拼写检查' }).click();
  const errors = page.locator('.spelling-error');
  await expect
    .poll(() => page.evaluate(() => window.desktop.spellWords(['hello', 'helllo', 'typilexzz'])))
    .toEqual([false, true, true]);
  await expect(errors).toHaveText(['helllo', 'typilexzz']);
  await app.evaluate(({ Menu }) => {
    let first = true;
    Menu.prototype.popup = function (options) {
      const item = this.items.find((i) => i.label === (first ? 'hello' : '添加到字典'));
      if (!item || !item.enabled)
        throw Error('Expected menu item: ' + this.items.map((i) => i.label).join(','));
      first = false;
      item.click(undefined, options?.window, {});
      options?.callback?.();
    };
  });
  await errors.first().click({ button: 'right' });
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe('hello hello typilexzz');
  await shortcut(page, 'z');
  await expect(errors).toHaveText(['helllo', 'typilexzz']);
  await errors.last().click({ button: 'right' });
  await expect
    .poll(() =>
      app.evaluate(({ session }) => session.defaultSession.listWordsInSpellCheckerDictionary()),
    )
    .toContain('typilexzz');
  await expect(errors).toHaveText(['helllo']);
  expect((await editorSnapshot(page)).source).toBe('hello helllo typilexzz');
});
import { mkdtemp, writeFile, readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { temporaryRoot, removeRunDirectory } from './electron-helpers';
import { launchNativeEditor } from './native-electron';
test('user words survive a real restart and a damaged dictionary is never overwritten', async () => {
  test.skip(process.platform === 'darwin', 'platform-managed dictionary');
  const directory = await mkdtemp(join(temporaryRoot, 'm4-dict-'));
  const profile = join(directory, 'profile');
  let editor: Awaited<ReturnType<typeof launchNativeEditor>> | undefined;
  try {
    editor = await launchNativeEditor({ profile });
    await expect
      .poll(() => editor!.page.evaluate(() => window.desktop.spellWords(['typilexzz'])))
      .toEqual([true]);
    expect(
      await editor.app.evaluate(({ session }) =>
        session.defaultSession.addWordToSpellCheckerDictionary('typilexzz'),
      ),
    ).toBe(true);
    await expect
      .poll(() => editor!.page.evaluate(() => window.desktop.spellWords(['typilexzz'])))
      .toEqual([false]);
    await editor.close();
    editor = await launchNativeEditor({ profile });
    await expect
      .poll(() => editor!.page.evaluate(() => window.desktop.spellWords(['typilexzz', 'helllo'])))
      .toEqual([false, true]);
    await editor.close();
    const broken = join(directory, 'damaged'),
      dict = join(broken, 'Dictionaries', 'en-US-10-2.bdic');
    await mkdir(join(broken, 'Dictionaries'), { recursive: true });
    await writeFile(dict, 'keep');
    editor = await launchNativeEditor({ profile: broken });
    await editor.page.getByRole('button', { name: '视图设置' }).click();
    await editor.page.getByRole('button', { name: '拼写检查' }).click();
    await expect(editor.page.locator('.cm-editor')).toHaveAttribute('data-spelling', 'unavailable');
    expect(await readFile(dict, 'utf8')).toBe('keep');
  } finally {
    await editor?.close();
    await removeRunDirectory(directory);
  }
});
