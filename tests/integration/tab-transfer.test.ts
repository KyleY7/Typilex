import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecoveryStore } from '../../src/main/files/recovery';
import { FileService } from '../../src/main/files/file-service';
import { TabTransfer } from '../../src/main/files/tab-transfer';
import type { TransferRequest } from '../../src/shared/transfer';
import { defaultSyntaxOptions } from '../../src/shared/markdown/syntax-options';
import { defaultGenerationOptions } from '../../src/shared/markdown/generation-options';
import { defaultFormattingOptions } from '../../src/shared/markdown/formatting-options';

describe('window handoff', () => {
  let profile: string, files: FileService, drafts: RecoveryStore, id: string, transfer: TabTransfer;
  const show = vi.fn(),
    destroy = vi.fn(),
    moved = vi.fn();
  function request(): TransferRequest {
    return {
      dirty: true,
      missing: false,
      recovered: false,
      requiresExplicitSave: false,
      savedRevision: 0,
      snapshot: {
        id,
        revision: 5,
        ownershipEpoch: 0,
        text: 'draft',
        newlines: [],
        selection: { main: 0, ranges: [{ anchor: 4, head: 0 }] },
        history: { done: [], undone: [] },
        scroll: { anchor: 1, offset: 0, left: 0 },
        options: {
          sourceMode: false,
          engine: 'katex',
          numbering: false,
          syntax: defaultSyntaxOptions,
          formatting: defaultFormattingOptions,
          generation: defaultGenerationOptions,
          input: {
            bracketPairs: true,
            markdownPairs: true,
            emojiAutomatic: true,
            listAssist: true,
            smartPunctuation: 'off',
          },
        },
      },
    };
  }
  beforeEach(async () => {
    profile = await mkdtemp(join(tmpdir(), 'typilex-transfer-'));
    files = new FileService();
    id = files.newDocument(5).id;
    drafts = new RecoveryStore(profile, (doc, owner) => files.grant(doc, owner));
    await drafts.initialize();
    transfer = new TabTransfer(
      files,
      drafts,
      async (bind) => bind({ id: 7, show, destroy }),
      moved,
    );
  });
  afterEach(async () => {
    vi.useRealTimers();
    vi.clearAllMocks();
    await rm(profile, { recursive: true, force: true });
  });
  async function start() {
    const pending = transfer.detach(request(), 5);
    await vi.waitFor(() => expect(transfer.bootstrap(7)).toBeDefined());
    const { snapshot, token, dirty } = transfer.bootstrap(7)!;
    return { pending, ack: { snapshot: structuredClone(snapshot), token, dirty } };
  }
  it('makes a durable draft before binding, authorizes only the target and consumes the token once', async () => {
    const { pending, ack } = await start();
    expect(
      JSON.parse(await readFile(join(profile, 'recovery', id + '.json'), 'utf8')).record.snapshot,
    ).toEqual(ack.snapshot);
    expect(transfer.bootstrap(5)).toBeUndefined();
    expect(() => files.getMetadata(id, 5)).toThrow();
    expect(() => files.getMetadata(id, 7)).toThrow();
    expect(() => transfer.accept(6, ack)).toThrow();
    expect(() => transfer.reject(5, ack.token)).toThrow();
    expect(() => transfer.accept(7, { ...ack, token: 'other' })).toThrow();
    expect(transfer.accept(7, ack)).toBe(1);
    await pending;
    expect(show).toHaveBeenCalledOnce();
    expect(moved).toHaveBeenCalledOnce();
    expect(() => transfer.accept(7, ack)).toThrow();
    expect(() => files.getMetadata(id, 5)).toThrow();
    expect(files.getMetadata(id, 7).id).toBe(id);
    await expect(
      files.saveDocument(
        {
          id,
          revision: 6,
          ownershipEpoch: 0,
          text: 'late',
          newlines: [],
          encoding: 'UTF-8',
          bom: false,
          defaultLineEnding: 'LF',
          saveAs: false,
        },
        7,
      ),
    ).rejects.toMatchObject({ code: 'STALE_OWNER' });
    await expect(drafts.clear(ack.snapshot, 5)).rejects.toThrow();
    await expect(drafts.clear(ack.snapshot, 7)).rejects.toThrow();
    await expect(drafts.persist({ ...ack.snapshot, ownershipEpoch: 1 }, 7)).resolves.toMatchObject({
      revision: 5,
    });
  });
  it.each(['content', 'selection', 'revision', 'history', 'dirty', 'closed', 'rejected'])(
    'rolls back on %s',
    async (reason) => {
      const { pending, ack } = await start();
      const failure = expect(pending).rejects.toThrow();
      if (reason === 'closed') transfer.closed(7);
      else if (reason === 'rejected') transfer.reject(7, ack.token);
      else {
        if (reason === 'content') ack.snapshot.text = 'other';
        if (reason === 'selection') ack.snapshot.selection.ranges[0].head = 2;
        if (reason === 'revision') ack.snapshot.revision++;
        if (reason === 'history') ack.snapshot.history.done.push({ changes: [5] });
        if (reason === 'dirty') ack.dirty = false;
        expect(() => transfer.accept(7, ack)).toThrow();
      }
      await failure;
      expect(transfer.bootstrap(7)).toBeUndefined();
      expect(destroy).toHaveBeenCalledOnce();
      expect(show).not.toHaveBeenCalled();
      expect(moved).not.toHaveBeenCalled();
      expect(files.getMetadata(id, 5).id).toBe(id);
      expect(() => files.getMetadata(id, 7)).toThrow();
    },
  );
  it('rolls back a stalled target after the deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { pending } = await start();
    const failure = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(15001);
    await failure;
    expect(destroy).toHaveBeenCalledOnce();
    expect(files.getMetadata(id, 5).id).toBe(id);
  });
});
