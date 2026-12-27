import { test, expect, editorSnapshot } from './m2-editor-fixture';
import { setDialogs, shortcut } from './electron-helpers';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import manifest from '../fixtures/corpus/manifest.json';
import { parseLineEndings } from '../../src/shared/eol';

test.use({ trace: 'off' });
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
for (let start = 0; start < 100; start += 10) {
  const cases = manifest.cases.slice(start, start + 10);
  test(`independent grammar files ${cases[0].id}–${cases.at(-1)!.id}: preview, source, save and reopen keep bytes`, async ({
    editor,
  }) => {
    test.setTimeout(120000);
    const { app, page, directory } = editor,
      copies = join(directory, 'copies');
    await mkdir(copies);
    await mkdir(join(directory, 'assets'));
    await copyFile(resolve('tests/fixtures/assets/seed.svg'), join(directory, 'assets/seed.svg'));
    const results: Array<{
      id: string;
      file: string;
      inputSha256: string;
      outputSha256: string;
      modesPreservedSelection: boolean;
      reopenedSourceCorrect: boolean;
      originalUnchanged: boolean;
    }> = [];
    try {
      for (const entry of cases) {
        const file = resolve('tests/fixtures/corpus', entry.file),
          output = join(copies, entry.file),
          bytes = await readFile(file);
        expect(hash(bytes), entry.file).toBe(entry.sha256);
        const logical = parseLineEndings(bytes.toString('utf8').replace(/^\uFEFF/, '')).text;
        await setDialogs(app, { openPaths: [file] });
        await shortcut(page, 'o');
        const tab = page.getByRole('tab', { selected: true });
        await expect(tab).toHaveText(entry.file);
        await expect.poll(async () => (await editorSnapshot(page)).source).toBe(logical);
        await shortcut(page, 'End');
        if (logical.length) await page.keyboard.press('ArrowLeft');
        const before = await editorSnapshot(page);
        await shortcut(page, '/');
        await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'source');
        expect(await editorSnapshot(page), `${entry.file} source mode`).toEqual(before);
        await shortcut(page, '/');
        await expect(page.locator('.workspace')).toHaveAttribute('data-mode', 'preview');
        expect(await editorSnapshot(page), `${entry.file} preview mode`).toEqual(before);
        await shortcut(page, 'Home');
        await shortcut(page, 'End');
        expect((await editorSnapshot(page)).source).toBe(logical);
        await expect(tab).toHaveAttribute('data-dirty', 'false');
        await setDialogs(app, { savePath: output });
        await shortcut(page, 'Shift+S');
        await expect
          .poll(async () => (await readFile(output).catch(() => null))?.equals(bytes))
          .toBe(true);
        await shortcut(page, 'w');
        await expect(page.getByRole('tab', { name: entry.file, exact: true })).toHaveCount(0);
        await setDialogs(app, { openPaths: [output] });
        await shortcut(page, 'o');
        await expect(page.getByRole('tab', { selected: true })).toHaveText(entry.file);
        expect((await editorSnapshot(page)).source).toBe(logical);
        await expect(page.getByRole('tab', { selected: true })).toHaveAttribute(
          'data-dirty',
          'false',
        );
        await shortcut(page, 'w');
        await expect(page.getByRole('tab', { name: entry.file, exact: true })).toHaveCount(0);
        expect(await readFile(file)).toEqual(bytes);
        results.push({
          id: entry.id,
          file: entry.file,
          inputSha256: hash(bytes),
          outputSha256: hash(await readFile(output)),
          modesPreservedSelection: true,
          reopenedSourceCorrect: true,
          originalUnchanged: true,
        });
      }
      expect(results).toHaveLength(10);
    } finally {
      await test.info().attach('corpus-file-results', {
        body: JSON.stringify({
          nativeOsImeAcceptance: false,
          sourceCount: cases.length,
          results,
        }),
        contentType: 'application/json',
      });
    }
  });
}
