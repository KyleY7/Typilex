import { afterEach, it, expect, vi } from 'vitest';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { rgPath } from '@vscode/ripgrep';
import { FolderService } from '../../src/main/files/folders';
import { FileService } from '../../src/main/files/file-service';
import { BackupStore } from '../../src/main/files/backups';
import { FolderSearch } from '../../src/main/files/folder-search';
import { setTimeout as wait } from 'node:timers/promises';
const cleanup: string[] = [];
afterEach(async () => {
  for (const root of cleanup.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
});
async function fixture(fallback = false) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'typilex-search-'));
  cleanup.push(dir);
  const folders = new FolderService(vi.fn()),
    store = new BackupStore(path.join(dir, '.history')),
    files = new FileService(undefined, store);
  const root = await folders.grant(dir, 4);
  const search = new FolderSearch(folders, files, fallback ? path.join(dir, 'missing') : rgPath);
  const call = (args: object, owner = 4) =>
    search.request(owner, { rootId: root.id, id: 'test', ...args });
  const start = (args: object = {}) =>
    call({ action: 'start', query: '中文', regex: false, sensitive: false, tabs: [], ...args });
  const finish = async (offset = 0) => {
    for (;;) {
      const page = await call({ action: 'page', offset });
      if (page.status !== 'running') return page;
      await wait(10);
    }
  };
  return { dir, files, store, call, start, finish };
}
for (const fallback of [false, true]) {
  it(
    'preserves Unicode columns, BOM, mixed EOL and backs up before replacing, fallback=' + fallback,
    async () => {
      const { dir, store, call, start, finish } = await fixture(fallback);
      const file = '第一章.md',
        target = path.join(dir, file),
        text = '\uFEFF🙂中文中文\r\n中文\n';
      await writeFile(target, text);
      await writeFile(path.join(dir, '.ignored'), text);
      await start();
      const page = await finish();
      expect(page.status, page.message).toBe('done');
      expect(page.fallback).toBe(fallback);
      expect(page.rows.map((h) => [h.line, h.from, h.to])).toEqual([
        [1, 2, 4],
        [1, 4, 6],
        [2, 0, 2],
      ]);
      const request = { file, replacement: '$1', action: 'apply' };
      await expect(call(request)).rejects.toThrow();
      await call({ ...request, action: 'preview' });
      await call(request);
      const versions = await store.list(target);
      expect(versions.entries).toHaveLength(1);
      expect(await store.preview(target, versions.entries[0].id)).toMatchObject({
        text: '🙂中文中文\n中文\n',
        bom: true,
        newlines: [
          { offset: 6, ending: 'CRLF' },
          { offset: 9, ending: 'LF' },
        ],
      });
      expect(await readFile(target, 'utf8')).toBe('\uFEFF🙂$1$1\r\n$1\n');
    },
  );
}
it('enforces owner, frozen plans, cancellation and stale job isolation', async () => {
  const { dir, call, start, finish } = await fixture();
  const file = 'test.md',
    target = path.join(dir, file);
  await writeFile(target, '中文');
  await start();
  await finish();
  const request = { file, replacement: 'ok', action: 'preview' };
  await expect(call(request, 5)).rejects.toThrow();
  await expect(call({ ...request, file: '../test.md' })).rejects.toThrow();
  await call(request);
  await writeFile(target, '中文\nexternal');
  await expect(call({ ...request, action: 'apply' })).rejects.toThrow();
  expect(await readFile(target, 'utf8')).toBe('中文\nexternal');
  await start({ id: 'new' });
  await expect(finish()).rejects.toThrow();
  expect((await call({ action: 'cancel', id: 'new' })).status).toBe('cancelled');
});
it('rejects backup failure and newly opened files without modifying their bytes', async () => {
  const { dir, files, store, call, start, finish } = await fixture();
  const file = 'chapter.md',
    target = path.join(dir, file);
  await writeFile(target, '中文');
  await start();
  await finish();
  const request = { file, replacement: 'new', action: 'preview' };
  await call(request);
  vi.spyOn(store, 'capture').mockRejectedValueOnce(Error('no space'));
  await expect(call({ ...request, action: 'apply' })).rejects.toThrow();
  expect(await readFile(target, 'utf8')).toBe('中文');
  await call(request);
  await files.openFile(target, 5);
  await expect(call({ ...request, action: 'apply' })).rejects.toThrow();
  expect(await readFile(target, 'utf8')).toBe('中文');
});
it('uses live editor snapshot, pages regex hits, reports invalid regex and truncation', async () => {
  const { dir, files, start, finish } = await fixture();
  const file = path.join(dir, 'live.md');
  await writeFile(file, 'A1');
  const { id } = await files.openFile(file, 4);
  await start({
    query: 'A[1-9]',
    regex: true,
    tabs: [{ id, revision: 7, text: 'a2\n'.repeat(94) }],
  });
  const page = await finish(80);
  expect(page.status, page.message).toBe('done');
  expect(page.total).toBe(94);
  expect(page.rows).toHaveLength(14);
  expect(page.rows[0]).toMatchObject({ tab: id, revision: 7, line: 81 });
  await start({ query: '(', regex: true });
  expect((await finish()).status).toBe('error');
  await writeFile(path.join(dir, 'many.md'), '中文'.repeat(50001));
  await start();
  expect((await finish()).status).toBe('truncated');
}, 15000);
it.runIf(process.env.TYPILEX_SEARCH_BENCH === '1')(
  '10k files, 100 MiB, complete result delivery',
  async () => {
    const { dir, start, finish } = await fixture();
    await Promise.all(
      Array.from({ length: 20 }, async (_, i) => {
        const folder = path.join(dir, String(i));
        await mkdir(folder);
        for (let j = 0; j < 500; j++) {
          const index = i * 500 + j;
          await writeFile(
            path.join(folder, j + '.md'),
            (index % 10 === 0 ? 'needle42\n' : 'ordinary\n').padEnd(
              index < 7600 ? 10486 : 10485,
              'x',
            ),
          );
        }
      }),
    );
    for (const round of [1, 2])
      for (const regex of [false, true]) {
        const begin = performance.now();
        await start({ query: regex ? 'needle[0-9]{2}' : 'needle42', regex, sensitive: true });
        const first = await finish();
        const found = first.rows;
        while (found.length < first.total) found.push(...(await finish(found.length)).rows);
        const elapsed = performance.now() - begin;
        console.log(
          JSON.stringify({
            round,
            regex,
            total: first.total,
            firstMs: first.firstMs,
            processMs: first.elapsedMs,
            elapsed,
          }),
        );
        expect(first.status).toBe('done');
        expect(new Set(found.map((h) => h.file)).size).toBe(1000);
        expect(elapsed).toBeLessThan(3000);
      }
  },
  180000,
);
