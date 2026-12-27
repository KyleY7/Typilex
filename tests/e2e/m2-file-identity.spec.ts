import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { selectAllAndType, setDialogs, shortcut } from './electron-helpers';

test.use({ trace: 'off' });

test('distinct filesystem identities stay separate even when numeric inode values collide', async ({
  editor,
}) => {
  const { app, page, directory } = editor;
  const seen = new Map<string, { file: string; exact: string; text: string }>();
  const files: Array<{ file: string; exact: string; text: string }> = [];
  let collision: typeof files | undefined;
  for (let index = 0; index < 128; index++) {
    const file = join(directory, `identity-${index}.md`);
    const text = `controlled independent document ${index}`;
    await writeFile(file, text);
    const ordinary = await stat(file);
    const exact = await stat(file, { bigint: true });
    const item = { file, exact: `${exact.dev}:${exact.ino}`, text };
    const key = `${ordinary.dev}:${ordinary.ino}`;
    const previous = seen.get(key);
    files.push(item);
    if (previous && previous.exact !== item.exact) {
      collision = [previous, item];
      break;
    }
    seen.set(key, item);
  }
  // Other platforms may have safe-sized IDs. They still exercise two actual files.
  const chosen = collision ?? files.slice(0, 2);
  expect(chosen[0]!.exact).not.toBe(chosen[1]!.exact);
  await test.info().attach('native-file-identities', {
    body: JSON.stringify({ numericCollisionObserved: !!collision, files: chosen }),
    contentType: 'application/json',
  });
  await setDialogs(app, { openPaths: chosen.map((item) => item.file) });
  await shortcut(page, 'o');
  for (const item of chosen) {
    await expect(
      page.getByRole('tab', { name: item.file.split(/[\\/]/).at(-1), exact: true }),
    ).toBeVisible();
  }
  await page.getByRole('tab', { name: chosen[0]!.file.split(/[\\/]/).at(-1), exact: true }).click();
  expect((await editorSnapshot(page)).source).toBe(chosen[0]!.text);
  await selectAllAndType(page, 'first independent edit');
  await page.getByRole('tab', { name: chosen[1]!.file.split(/[\\/]/).at(-1), exact: true }).click();
  expect((await editorSnapshot(page)).source).toBe(chosen[1]!.text);
  await selectAllAndType(page, 'second independent edit');
  await shortcut(page, 'z');
  await expect.poll(async () => (await editorSnapshot(page)).source).toBe(chosen[1]!.text);
  await page
    .getByRole('tab', {
      name: new RegExp(chosen[0]!.file.split(/[\\/]/).at(-1)!.replace('.', '\\.')),
    })
    .click();
  expect((await editorSnapshot(page)).source).toBe('first independent edit');
});
