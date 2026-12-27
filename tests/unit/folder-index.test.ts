import { describe, it, expect, vi } from 'vitest';
import { scanFolder, type IndexCommand } from '../../src/renderer/ui/folder-index';
import type { FolderEntry, FolderListing } from '../../src/shared/folders';
import { matchQuickOpen } from '../../src/shared/quick-open';
const root = { id: 'granted', name: 'notes', path: 'C:\\notes' };
function row(name: string, extra: Partial<FolderEntry> = {}): FolderEntry {
  return {
    name,
    kind: 'file',
    segments: [name],
    link: false,
    accessible: true,
    hidden: false,
    ...extra,
  };
}
function receiver() {
  const commands: IndexCommand[] = [];
  return {
    send: (command: IndexCommand) => {
      commands.push(command);
    },
    commands,
    items: () => commands.flatMap((c) => (c.type === 'append' ? c.items : [])),
  };
}
describe('bounded folder filename index', () => {
  it('walks ordinary descendants with a root capability, filters aliases and matches slash styles', async () => {
    const out = receiver(),
      abort = new AbortController();
    const read = vi
      .fn()
      .mockResolvedValueOnce({
        entries: [
          row('dir', { kind: 'directory' }),
          row('alias', { kind: 'directory', link: true }),
          row('filelink', { link: true }),
          row('hidden', { hidden: true }),
          row('denied', { accessible: false }),
        ],
        truncated: false,
      })
      .mockResolvedValueOnce({
        entries: [row('文档.md', { segments: ['dir', '文档.md'] })],
        truncated: false,
      });
    await scanFolder(root, true, read, abort.signal, out.send);
    expect(read.mock.calls).toEqual(
      [[], ['dir']].map((segments) => [{ rootId: root.id, segments, filter: { mode: 'normal' } }]),
    );
    expect(out.items()).toMatchObject([
      {
        path: 'C:\\notes\\dir\\文档.md',
        folder: { rootId: root.id, segments: ['dir', '文档.md'] },
      },
    ]);
    expect(matchQuickOpen(out.items(), 'dir/文档')).toHaveLength(1);
    expect(matchQuickOpen(out.items(), 'notes')).toEqual([]);
    expect(matchQuickOpen(out.items(), 'dir\\文档')).toHaveLength(1);
    expect(out.commands.at(-1)).toMatchObject({
      progress: { complete: true, truncated: false, skipped: 0 },
    });
  });
  it('drops a late first directory after cancellation and never descends into its children', async () => {
    const out = receiver(),
      abort = new AbortController();
    let finish!: (value: FolderListing) => void;
    const read = vi.fn(
      () =>
        new Promise<FolderListing>((resolve) => {
          finish = resolve;
        }),
    );
    const scan = scanFolder(root, true, read, abort.signal, out.send);
    abort.abort();
    finish({ entries: [row('late'), row('dir', { kind: 'directory' })], truncated: false });
    await scan;
    expect(read).toHaveBeenCalledTimes(1);
    expect(out.commands).toEqual([]);
  });
  it('reports partial results, unreadable directories and fatal root errors explicitly', async () => {
    const out = receiver(),
      abort = new AbortController();
    const read = vi
      .fn()
      .mockResolvedValueOnce({
        entries: [row('fail', { kind: 'directory' }), row('ok')],
        truncated: true,
      })
      .mockRejectedValue(Error('denied'));
    await scanFolder(root, true, read, abort.signal, out.send);
    expect(out.items().map((item) => item.name)).toEqual(['ok']);
    expect(out.commands.at(-1)).toMatchObject({
      progress: { complete: true, truncated: true, skipped: 1 },
    });
    await scanFolder(root, true, read, abort.signal, out.send);
    expect(out.commands.at(-1)).toMatchObject({ progress: { complete: true, error: 'denied' } });
  });
  it('limits the catalog, including nested directories and preserves the root separator', async () => {
    const out = receiver();
    await scanFolder(
      { ...root, path: '/' },
      false,
      async () => ({ entries: [row('a'), row('b')], truncated: false }),
      new AbortController().signal,
      out.send,
      1,
    );
    expect(out.items().map((item) => item.path)).toEqual(['/a']);
    expect(out.commands.at(-1)).toMatchObject({ progress: { complete: true, truncated: true } });
  });
});
