import { describe, it, expect } from 'vitest';
import { locatePandoc, runBinary } from '../../src/main/pandoc';
import { validArgs, validPage, defaultPage } from '../../src/shared/export-contracts';
import { writeStateFile } from '../../src/main/files/atomic-state';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
describe('export boundaries', () => {
  it('rejects external programs, paths, templates and uncontrolled arguments', () => {
    for (const arg of [
      '--lua-filter=bad',
      '--filter x',
      '--output=x',
      '--defaults=bad',
      '--template=x',
      '--toc;show',
      '--wrap=invalid',
      '--sandbox=false',
    ])
      expect(validArgs(arg)).toBe(false);
    expect(validArgs('--toc --wrap=none --columns=120')).toBe(true);
    expect(validPage({ ...defaultPage, width: 99999 })).toBe(false);
  });
  it('guides missing setup and terminates timeouts', async () => {
    await expect(
      locatePandoc(join(tmpdir(), 'typilex-no-such-pandoc-setting'), ''),
    ).rejects.toMatchObject({ code: 'PANDOC_MISSING' });
    await expect(
      runBinary(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], '', 150),
    ).rejects.toThrow('超时');
  });
  it('leaves the original intact on permission failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'typilex-output-'));
    try {
      const file = join(dir, 'test.png');
      await writeFile(file, 'original');
      await expect(
        writeStateFile(file, Buffer.from('new'), async () => {
          throw Object.assign(Error('denied'), { code: 'EACCES' });
        }),
      ).rejects.toThrow('denied');
      expect(await readFile(file, 'utf8')).toBe('original');
      expect(await readdir(dir)).toEqual(['test.png']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
