import { test, expect } from './m2-editor-fixture';
import { setDialogs, selectAllAndType } from './electron-helpers';
import { pandocFormats } from '../../src/shared/export-contracts';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
test.use({ trace: 'off' });
test('configured Pandoc exports eleven real formats', async ({ editor }, info) => {
  test.skip(process.env.TYPILEX_PANDOC !== '1', 'Requires installed Pandoc 3');
  test.setTimeout(120000);
  const { app, page } = editor;
  await selectAllAndType(page, '# Typilex Proof\n\n中文内容 **Bold**\n\n- One\n- Two\n\n$x^2$');
  for (const [format, ext] of Object.entries(pandocFormats)) {
    const savePath = info.outputPath('proof.' + ext);
    await setDialogs(app, { savePath });
    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()
        ?.items.flatMap((i) => i.submenu?.items ?? [])
        .find((i) => i.label === '导出与页面设置…')!
        .click();
    });
    const dialog = page.getByRole('dialog', { name: '导出与页面设置' });
    await dialog.getByRole('combobox').first().selectOption(format);
    await dialog.getByPlaceholder('--standalone --toc').fill('--standalone');
    await dialog.getByRole('button', { name: '导出…' }).click();
    await expect(page.locator('.notice')).toContainText('已导出 proof.' + ext);
    const bytes = await readFile(savePath);
    if (['docx', 'odt', 'epub'].includes(ext)) {
      expect(bytes.subarray(0, 2).toString()).toBe('PK');
      expect(bytes.toString('latin1')).toContain(
        ext === 'docx'
          ? 'word/document.xml'
          : ext === 'odt'
            ? 'content.xml'
            : 'META-INF/container.xml',
      );
      expect(
        execFileSync('pandoc', [savePath, '-t', 'plain'], { encoding: 'utf8', windowsHide: true }),
      ).toContain('Typilex Proof');
    } else {
      const signatures: Record<string, RegExp> = {
        rtf: /\\rtf1/,
        latex: /\\documentclass/,
        org: /^\* Typilex/m,
        textile: /h1.*Typilex/,
        rst: /Typilex Proof\r?\n[=-]+/,
        opml: /<opml/,
        mediawiki: /= Typilex Proof =/,
        dokuwiki: /====== Typilex Proof ======/,
      };
      expect(bytes.toString()).toMatch(signatures[format]!);
      expect(bytes.toString()).toContain('Typilex');
    }
  }
});
