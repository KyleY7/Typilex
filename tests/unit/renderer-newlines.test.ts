import { describe, expect, it } from 'vitest';
import { EditorState, Transaction } from '@codemirror/state';
import type { TransactionSpec } from '@codemirror/state';
import { history, redo, undo } from '@codemirror/commands';
import type { LineEnding, NewlineEntry } from '../../src/shared/contracts';
import { newlineEntries, preserveNewlines, sameNewlines } from '../../src/renderer/editor/newlines';

function editor(text: string, entries: NewlineEntry[], ending: LineEnding = 'CRLF') {
  let state = EditorState.create({
    doc: text,
    extensions: [history(), preserveNewlines(entries, ending)],
  });
  const target = {
    get state() {
      return state;
    },
    dispatch(transaction: Transaction | TransactionSpec) {
      state =
        transaction instanceof Transaction ? transaction.state : state.update(transaction).state;
    },
  };
  return target;
}

const mixed = [
  { offset: 1, ending: 'CRLF' as const },
  { offset: 3, ending: 'CR' as const },
  { offset: 5, ending: 'LF' as const },
];

describe('renderer newline state', () => {
  it('retains every original ending and follows insertion at either edge', () => {
    const target = editor('a\nb\nc\nd', mixed);
    target.dispatch({ changes: { from: 1, insert: 'x\n' } });
    expect(newlineEntries(target.state)).toEqual([
      { offset: 2, ending: 'CRLF' },
      { offset: 3, ending: 'CRLF' },
      { offset: 5, ending: 'CR' },
      { offset: 7, ending: 'LF' },
    ]);
    target.dispatch({ changes: { from: 4, insert: '\n' } });
    expect(newlineEntries(target.state)).toEqual([
      { offset: 2, ending: 'CRLF' },
      { offset: 3, ending: 'CRLF' },
      { offset: 4, ending: 'CRLF' },
      { offset: 6, ending: 'CR' },
      { offset: 8, ending: 'LF' },
    ]);
  });

  it('removes replaced newlines and uses the document default for inserted ones', () => {
    const target = editor('a\nb\nc\nd', mixed, 'LF');
    target.dispatch({ changes: { from: 2, to: 6, insert: 'B\nC\n' } });
    expect(newlineEntries(target.state)).toEqual([
      { offset: 1, ending: 'CRLF' },
      { offset: 3, ending: 'LF' },
      { offset: 5, ending: 'LF' },
    ]);
  });

  it('replaces a newline style even when the inserted text starts with the same LF', () => {
    const target = editor('a\nb\nc\nd', mixed, 'LF');
    target.dispatch({ changes: { from: 3, to: 4, insert: '\nI' } });
    expect(newlineEntries(target.state)).toEqual([
      { offset: 1, ending: 'CRLF' },
      { offset: 3, ending: 'LF' },
      { offset: 6, ending: 'LF' },
    ]);
    expect(undo(target)).toBe(true);
    expect(newlineEntries(target.state)).toEqual(mixed);
  });

  it('restores mixed newline metadata on undo and redo', () => {
    const target = editor('a\nb\nc\nd', mixed, 'LF');
    const original = target.state;
    target.dispatch({ changes: { from: 0, to: 6, insert: 'A\nB\nC\n' } });
    expect(newlineEntries(target.state)).toEqual([
      { offset: 1, ending: 'LF' },
      { offset: 3, ending: 'LF' },
      { offset: 5, ending: 'LF' },
    ]);
    expect(undo(target)).toBe(true);
    expect(target.state.doc.toString()).toBe('a\nb\nc\nd');
    expect(newlineEntries(target.state)).toEqual(mixed);
    expect(sameNewlines(target.state, original)).toBe(true);
    expect(redo(target)).toBe(true);
    expect(newlineEntries(target.state)).toEqual([
      { offset: 1, ending: 'LF' },
      { offset: 3, ending: 'LF' },
      { offset: 5, ending: 'LF' },
    ]);
  });

  it('restores mapped metadata after a combined history event', () => {
    const target = editor('a\nb\nc\nd', mixed, 'LF');
    target.dispatch({
      changes: { from: 0, to: 4, insert: 'z' },
      annotations: Transaction.userEvent.of('input.type'),
    });
    target.dispatch({
      changes: { from: 1, to: 3, insert: 'Z' },
      annotations: Transaction.userEvent.of('input.type'),
    });
    expect(target.state.doc.toString()).toBe('zZd');
    expect(undo(target)).toBe(true);
    expect(target.state.doc.toString()).toBe('a\nb\nc\nd');
    expect(newlineEntries(target.state)).toEqual(mixed);
    expect(redo(target)).toBe(true);
    expect(newlineEntries(target.state)).toEqual([]);
  });

  it('supports disjoint replacements in a transaction', () => {
    const target = editor('a\nb\nc\nd', mixed);
    target.dispatch({
      changes: [
        { from: 0, to: 2, insert: 'A\nA\n' },
        { from: 5, to: 6, insert: '' },
      ],
    });
    expect(newlineEntries(target.state)).toEqual([
      { offset: 1, ending: 'CRLF' },
      { offset: 3, ending: 'CRLF' },
      { offset: 5, ending: 'CR' },
    ]);
    expect(undo(target)).toBe(true);
    expect(newlineEntries(target.state)).toEqual(mixed);
  });

  it('does not retain a marker for an inserted then removed newline in one history group', () => {
    for (const [text, entries] of [
      ['a', []],
      ['a\nb', [{ offset: 1, ending: 'CRLF' }]],
    ] as [string, NewlineEntry[]][]) {
      const target = editor(text, entries, 'LF');
      target.dispatch({
        changes: { from: 1, insert: '\n' },
        annotations: Transaction.userEvent.of('input.type'),
      });
      target.dispatch({
        changes: { from: 1, to: 2 },
        annotations: Transaction.userEvent.of('input.type'),
      });
      expect(undo(target)).toBe(true);
      expect(target.state.doc.toString()).toBe(text);
      expect(newlineEntries(target.state)).toEqual(entries);
      // CodeMirror may omit the redo entry for a history group with no net change.
      redo(target);
      expect(newlineEntries(target.state)).toEqual(entries);
    }
  });

  it('keeps empty and no-final-newline documents unchanged', () => {
    for (const text of ['', '文本 without final newline']) {
      const target = editor(text, []);
      target.dispatch({ selection: { anchor: text.length } });
      expect(target.state.doc.toString()).toBe(text);
      expect(newlineEntries(target.state)).toEqual([]);
    }
  });

  it('matches a character-identity reference through 2,000 seeded edits and full history cycles', () => {
    type Character = string | { ending: LineEnding };
    let seed = 948523;
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % limit;
    };
    const entries = (characters: Character[]): NewlineEntry[] =>
      characters.flatMap((character, offset) =>
        typeof character === 'object' ? [{ offset, ending: character.ending }] : [],
      );
    const text = (characters: Character[]) =>
      characters.map((character) => (typeof character === 'object' ? '\n' : character)).join('');
    for (let run = 0; run < 100; run += 1) {
      const characters: Character[] = [
        'a',
        { ending: 'CRLF' },
        'b',
        { ending: 'CR' },
        'c',
        { ending: 'LF' },
        'd',
      ];
      const target = editor(text(characters), entries(characters), 'LF');
      for (let edit = 0; edit < 20; edit += 1) {
        const from = random(characters.length + 1);
        const to = from + random(characters.length - from + 1);
        const insert: Character[] = Array.from({ length: random(5) }, () =>
          random(3) === 0 ? { ending: 'LF' } : String.fromCharCode(65 + random(26)),
        );
        target.dispatch({
          changes: { from, to, insert: text(insert) },
          annotations: Transaction.userEvent.of('input.type'),
        });
        characters.splice(from, to - from, ...insert);
        expect(newlineEntries(target.state)).toEqual(entries(characters));
      }
      for (let count = 0; undo(target); count += 1) expect(count).toBeLessThan(100);
      expect(target.state.doc.toString()).toBe('a\nb\nc\nd');
      expect(newlineEntries(target.state)).toEqual(mixed);
      for (let count = 0; redo(target); count += 1) expect(count).toBeLessThan(100);
      expect(target.state.doc.toString()).toBe(text(characters));
      expect(newlineEntries(target.state)).toEqual(entries(characters));
    }
  });
});
