import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { tableNavigationTransaction } from '../../src/renderer/editor/table-navigation';

const source = '| A | B |\n| - | - |\n| x | y |';
function create(doc: string, ranges: Array<[number, number]>, readOnly = false) {
  return EditorState.create({
    doc,
    selection: EditorSelection.create(ranges.map(([a, h]) => EditorSelection.range(a, h))),
    extensions: [
      createMarkdownSupport(),
      history(),
      EditorState.allowMultipleSelections.of(true),
      EditorState.readOnly.of(readOnly),
    ],
  });
}
function move(state: EditorState, forward: boolean) {
  const spec = tableNavigationTransaction(state, forward);
  expect(spec).not.toBe(false);
  return state.update(spec || {}).state;
}

describe('table navigation transactions', () => {
  it('changes only selection for normal Tab, including reverse selections and Shift+Tab', () => {
    const initial = create(source, [[3, 2]]);
    const next = move(initial, true);
    expect(next.doc).toBe(initial.doc);
    expect(next.selection.main.from).toBe(6);
    expect(next.selection.main.to).toBe(7);
    expect(move(next, false).selection.main.from).toBe(2);
  });

  it('never turns a cross-cell selection into an indentation or replacement', () => {
    const initial = create(source, [[2, 7]]);
    const next = move(initial, true);
    expect(next.doc).toBe(initial.doc);
    expect(next.selection.eq(initial.selection, true)).toBe(true);
  });

  it('preserves readonly text and delegates non-table Tab to normal editing', () => {
    const readonly = create(source, [[26, 26]], true);
    const unchanged = move(readonly, true);
    expect(unchanged.doc).toBe(readonly.doc);
    expect(unchanged.selection.eq(readonly.selection, true)).toBe(true);
    expect(tableNavigationTransaction(create('ordinary', [[2, 2]]), true)).toBe(false);
  });

  it('appends one row as an isolated single undo unit', () => {
    let state = create(source, [[26, 26]]);
    state = move(state, true);
    expect(state.doc.toString()).toBe(source + '\n|  |  |');
    expect(state.selection.main.head).toBe(source.length + 4);
    expect(
      undo({
        state,
        dispatch: (transaction) => {
          state = transaction.state;
        },
      }),
    ).toBe(true);
    expect(state.doc.toString()).toBe(source);
    expect(state.selection.main.head).toBe(26);
  });

  it('materializes a short row in one undo unit and preserves all previous bytes', () => {
    const short = 'A | B\n- | -\nx';
    let state = move(create(short, [[short.length, short.length]]), true);
    expect(state.doc.toString()).toBe(short + ' |  |');
    expect(
      undo({
        state,
        dispatch: (transaction) => {
          state = transaction.state;
        },
      }),
    ).toBe(true);
    expect(state.doc.toString()).toBe(short);
  });

  it('moves every cursor instead of silently using only the primary cursor', () => {
    const initial = create(source, [
      [2, 2],
      [22, 22],
    ]);
    const next = move(initial, true);
    expect(next.doc).toBe(initial.doc);
    expect(next.selection.ranges.map((range) => [range.from, range.to])).toEqual([
      [6, 7],
      [26, 27],
    ]);
  });

  it('merges an append and navigation without moving an existing source cell into inserted text', () => {
    const initial = create(source, [
      [22, 22],
      [26, 26],
    ]);
    const next = move(initial, true);
    expect(next.doc.toString()).toBe(source + '\n|  |  |');
    expect(next.selection.ranges.map((range) => [range.from, range.to])).toEqual([
      [26, 27],
      [source.length + 4, source.length + 4],
    ]);
  });

  it('deduplicates missing-cell insertions while keeping both target cells', () => {
    const short = 'A | B | C\n- | - | -\nx';
    const initial = create(short, [
      [short.length - 1, short.length - 1],
      [short.length, short.length],
    ]);
    const next = move(initial, true);
    expect(next.doc.toString()).toBe(short + ' |  |  |');
    expect(next.selection.ranges).toHaveLength(1);
  });

  it('combines edits in separate tables and maps later targets through earlier insertions', () => {
    const first = 'A | B\n- | -\nx';
    const full = first + '\n\n' + first;
    const initial = create(full, [
      [first.length, first.length],
      [full.length, full.length],
    ]);
    const next = move(initial, true);
    expect(next.doc.toString()).toBe(first + ' |  |\n\n' + first + ' |  |');
    expect(next.selection.ranges.map((range) => range.head)).toEqual([
      first.length + 4,
      full.length + 9,
    ]);
  });

  it('does not modify mixed table and ordinary-text multi-cursor selections', () => {
    const full = source + '\n\nend';
    const initial = create(full, [
      [2, 2],
      [full.length, full.length],
    ]);
    const next = move(initial, true);
    expect(next.doc).toBe(initial.doc);
    expect(next.selection.eq(initial.selection, true)).toBe(true);
  });
});
