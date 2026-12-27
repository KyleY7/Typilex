import { it, expect, vi } from 'vitest';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uploadBatch, commandArgs, checkedURL } from '../../src/main/uploads';
import { editorDefaults } from '../../src/shared/editor-settings';
it.each([
  'javascript:run()',
  'file:///test',
  'data:text/html,test',
  'http://name:password@localhost/x',
  '//server/path',
  'https://x/\n<img>',
  'http://x/\\a',
  '',
])('rejects bad result %s', (s) => expect(() => checkedURL(s)).toThrow());
it.each(['x', '{}', '[]', '["{file}","{file}"]', '["--path={file}"]', '["{file}",1]'])(
  'rejects invalid arguments %s',
  (s) => expect(() => commandArgs(s)).toThrow(),
);
it('custom program gets the exact path once as an argument, repeated references share output, no shell', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'typilex 图片 '));
  try {
    const script = join(dir, 'local-program.cjs'),
      name = '测试 #1 & sample.png',
      file = join(dir, name),
      log = join(dir, 'arguments.json');
    await writeFile(
      file,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    );
    await writeFile(
      script,
      "require('node:fs').writeFileSync(process.argv[2],JSON.stringify(process.argv.slice(3)));console.log('https://example.invalid/ok.png')",
    );
    const config = {
      ...editorDefaults,
      uploader: 'command' as const,
      uploadProgram: process.execPath,
      uploadArgs: JSON.stringify([script, log, '{file}', 'other arg']),
    };
    const ask = vi.fn(async () => true),
      progress = vi.fn();
    const link = encodeURIComponent(name);
    const result = await uploadBatch(
      [link, link],
      join(dir, 'file.md'),
      config,
      new AbortController().signal,
      ask,
      progress,
      () => true,
    );
    expect(result.errors).toEqual([]);
    expect(result.urls).toEqual(Array(2).fill('https://example.invalid/ok.png'));
    expect(JSON.parse(await readFile(log, 'utf8'))).toEqual([file, 'other arg']);
    expect(progress).toHaveBeenCalledExactlyOnceWith(1, 1);
    expect(ask).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(file));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
