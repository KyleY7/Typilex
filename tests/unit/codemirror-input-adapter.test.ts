import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { adaptCodeMirrorWindowsInput, codeMirrorViewSha256 } from '../../codemirror-windows-input';

it('only adapts the reviewed upstream bytes and emits syntactically valid JavaScript', async () => {
  const source = await readFile(
    new URL('../../node_modules/@codemirror/view/dist/index.js', import.meta.url),
    'utf8',
  );
  expect(createHash('sha256').update(source).digest('hex')).toBe(codeMirrorViewSha256);
  const patched = adaptCodeMirrorWindowsInput(source, '/generated/input-window.ts');
  const result = ts.transpileModule(patched, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    reportDiagnostics: true,
  });
  expect(result.diagnostics).toEqual([]);
  expect(() => adaptCodeMirrorWindowsInput(source + '\n', '/generated/input-window.ts')).toThrow(
    'reviewed',
  );
  expect(() => adaptCodeMirrorWindowsInput(patched, '/generated/input-window.ts')).toThrow(
    'reviewed',
  );
});
