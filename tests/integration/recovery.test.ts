import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { RecoveryStore } from '../../src/main/files/recovery';
import { FileService } from '../../src/main/files/file-service';
import { writeStateFile } from '../../src/main/files/atomic-state';
import type { EditorSnapshot } from '../../src/shared/recovery';
import { defaultSyntaxOptions } from '../../src/shared/markdown/syntax-options';
import { defaultGenerationOptions } from '../../src/shared/markdown/generation-options';
import { defaultFormattingOptions } from '../../src/shared/markdown/formatting-options';

describe('durable draft recovery', () => {
  let profile: string, files: FileService, store: RecoveryStore, id: string;
  let fail: boolean;
  const path = () => join(profile, 'recovery', id + '.json');
  const grant = (doc: string, owner: number) => files.grant(doc, owner);
  function snapshot(revision: number): EditorSnapshot {
    return {
      id,
      revision,
      ownershipEpoch: 0,
      text: '甲\n乙' + revision,
      newlines: [{ offset: 1, ending: 'CRLF' }],
      selection: { main: 0, ranges: [{ anchor: 1, head: 0 }] },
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
    };
  }
  beforeEach(async () => {
    profile = await mkdtemp(join(tmpdir(), 'typilex-recovery-'));
    files = new FileService();
    id = files.newDocument(5).id;
    fail = false;
    store = new RecoveryStore(profile, grant, (file, data) =>
      writeStateFile(
        file,
        data,
        fail
          ? async () => {
              throw Error('rename failed');
            }
          : undefined,
      ),
    );
    await store.initialize();
  });
  afterEach(async () => {
    await rm(profile, { recursive: true, force: true });
  });
  it('binds sender, epoch and revision, protects the last ACK on rename failure and ignores stale cleanup', async () => {
    await store.persist(snapshot(2), 5);
    const old = await readFile(path());
    await expect(store.persist(snapshot(1), 5)).rejects.toThrow();
    await expect(store.persist(snapshot(3), 6)).rejects.toThrow();
    await expect(store.persist({ ...snapshot(3), ownershipEpoch: 1 }, 5)).rejects.toThrow();
    await expect(store.persist({ ...snapshot(3), id: '../escape' }, 5)).rejects.toThrow();
    await expect(store.persist({ ...snapshot(3), newlines: [] }, 5)).rejects.toThrow();
    fail = true;
    await expect(store.persist(snapshot(3), 5)).rejects.toThrow('rename failed');
    expect(await readFile(path())).toEqual(old);
    fail = false;
    const [latest, clear] = await Promise.all([
      store.persist(snapshot(4), 5),
      store.clear(snapshot(3), 5),
    ]);
    expect(clear).toBe(false);
    const restart = new RecoveryStore(profile, grant);
    await restart.initialize();
    expect(restart.list().items).toEqual([latest]);
    expect((await restart.inspect(latest)).snapshot).toEqual(snapshot(4));
    await expect(restart.discard({ ...latest, digest: 'incorrect' })).rejects.toThrow();
    await expect(
      restart.claim(latest, async () => {
        throw Error('cancel');
      }),
    ).rejects.toThrow();
    expect(restart.list().items).toEqual([latest]);
    await restart.discard(latest);
    expect(restart.list().items).toHaveLength(0);
    await expect(readFile(path())).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('retains corrupted and partial files, rejects replay after explicit cleanup and never deletes a newer session marker', async () => {
    await store.persist(snapshot(1), 5);
    expect(await store.clear(snapshot(1), 5)).toBe(true);
    await expect(store.persist(snapshot(1), 5)).rejects.toThrow();
    await store.persist(snapshot(2), 5);
    const original = await readFile(path(), 'utf8');
    await writeFile(path(), original.replace('甲', '壹'));
    await writeFile(join(profile, 'recovery', '.state-' + randomUUID() + '.tmp'), '{');
    const restart = new RecoveryStore(profile, grant);
    await restart.initialize();
    expect(restart.list()).toEqual({ items: [], damaged: 2 });
    await expect(store.finish()).rejects.toThrow();
    await restart.finish();
    expect(await readdir(join(profile, 'recovery'))).toHaveLength(2);
  });
  it('separates the latest disk baseline from a recovered draft and refuses duplicate identities', async () => {
    const file = join(profile, 'draft.md');
    await writeFile(file, 'original');
    const doc = await files.openFile(file, 5);
    id = doc.id;
    const latest = await store.persist(snapshot(1), 5);
    await writeFile(file, 'disk changed');
    const restart = new RecoveryStore(profile, grant);
    await restart.initialize();
    const { metadata, snapshot: draft } = await restart.inspect(latest);
    expect(await files.previewRecovery(metadata, draft.text)).toEqual({
      disk: 'changed',
      text: draft.text,
      diskText: 'disk changed',
    });
    await expect(files.restoreRecovery(metadata, 7, 1)).rejects.toThrow();
    files.releaseOwner(5);
    const opened = await restart.claim(latest, () => files.restoreRecovery(metadata, 7, 1));
    expect(opened.text).toBe('disk changed');
    expect(opened.id).toBe(id);
    await expect(restart.persist(draft, 7)).rejects.toThrow();
    await restart.persist({ ...draft, ownershipEpoch: 1 }, 7);
    expect(await readFile(file, 'utf8')).toBe('disk changed');
  });
});
