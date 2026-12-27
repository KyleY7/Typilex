import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { codeEditing } from '../../src/renderer/editor/code-editing';
import { livePreview, previewState } from '../../src/renderer/editor/live-preview/runtime';
import { listNumberState } from '../../src/renderer/editor/list-number-state';
import { buildListNumberIndex, listNumberAt } from '../../src/shared/markdown/list-numbering';
function create(doc: string) {
  let state = EditorState.create({
    doc,
    selection: { anchor: doc.length },
    extensions: [codeEditing(() => false), livePreview()],
  });
  expect(ensureSyntaxTree(state, doc.length, 1000)).not.toBeNull();
  state = state.update({}).state;
  return state;
}
function entries(state: EditorState) {
  const result: Array<[number, number, string]> = [];
  for (const cursor = state.field(listNumberState).index.iter(); cursor.value; cursor.next())
    result.push([cursor.from, cursor.to, cursor.value.label]);
  return result;
}
describe('GFM semantic ordered-list numbering', () => {
  it.each([
    ['1. one\n1. two\n1. three', ['1.', '2.', '3.']],
    ['3. one\n99. two\n1. three', ['3.', '4.', '5.']],
    ['0) zero\n0) next', ['0)', '1)']],
    ['5. parent\n   8. child\n   8. child\n5. parent', ['5.', '8.', '9.', '6.']],
    ['1. [x] parent\n   1. child\n   1. child\n1. [ ] sibling', ['1.', '1.', '2.', '2.']],
    ['1. first\n\n1. second\n\n   body', ['1.', '2.']],
    ['1. one\n\nparagraph\n\n8. other', ['1.', '8.']],
    ['999999999. one\n1. next', ['999999999.', '1000000000.']],
  ])('derives numbering from the first marker and sibling order: %s', (source, expected) => {
    const state = create(source);
    expect(entries(state).map((entry) => entry[2])).toEqual(expected);
    for (const [from, , label] of entries(state))
      expect(listNumberAt(state.field(listNumberState).index, from)).toBe(label);
    expect(state.doc.toString()).toBe(source);
  });
  it('uses semantic numbers in normal, heading and task rows while keeping raw markers', () => {
    const state = create('1. first\n1. # title\n1. [x] task\n\nend'),
      rows = state
        .field(previewState)
        .decisions.blockWidgets.flatMap((widget) => widget.lines)
        .filter((line) => line.marker);
    expect(rows.map((line) => [line.marker, line.displayMarker ?? line.marker])).toEqual([
      ['1.', '1.'],
      ['1.', '2.'],
      ['1.', '3.'],
    ]);
    expect(rows.at(-1)?.task?.checked).toBe(true);
  });
  it('updates distant widget keys when only the first source marker changes', () => {
    const before = create('1. one\n1. two\n1. three\n\nend'),
      previous = before.field(previewState).decisions.blockWidgets;
    const after = before.update({ changes: { from: 0, to: 1, insert: '7' } }).state,
      current = after.field(previewState).decisions.blockWidgets;
    expect(entries(after).map((entry) => entry[2])).toEqual(['7.', '8.', '9.']);
    expect(current[1]?.key).not.toBe(previous[1]?.key);
    expect(current[2]?.key).not.toBe(previous[2]?.key);
    expect(after.doc.toString()).toBe('7. one\n1. two\n1. three\n\nend');
  });
  it('keeps table prefixes and their keys synchronized with the parent ordered item', () => {
    const before = create('1. first\n1. | A | B |\n   | - | - |\n   | x | y |\n\nend'),
      table = before
        .field(previewState)
        .decisions.blockWidgets.find((widget) => widget.kind === 'table');
    expect(table?.table?.markers).toEqual(['2.']);
    const after = before.update({ changes: { from: 0, to: 1, insert: '4' } }).state,
      updated = after
        .field(previewState)
        .decisions.blockWidgets.find((widget) => widget.kind === 'table');
    expect(updated?.table?.markers).toEqual(['5.']);
    expect(updated?.key).not.toBe(table?.key);
  });
  it('does not index numeric code, HTML, math, metadata or inline literals', () => {
    const state = create(
      '---\ntitle: 1. text\n---\n\n```md\n1. code\n```\n\n    1. indented\n\n<div>\n1. html\n</div>\n\n$$\n1. math\n$$\n\n`1. inline`',
    );
    expect(entries(state)).toEqual([]);
  });
  it('keeps a partially parsed marker and its unknown suffix out of the number index', () => {
    const state = create('3. first\n12. second\n1. third'),
      second = state.doc.toString().indexOf('12.');
    const index = buildListNumberIndex(state.doc, syntaxTree(state), second + 1);
    expect(index.size).toBe(1);
    expect(listNumberAt(index, 0)).toBe('3.');
    expect(listNumberAt(index, second)).toBeUndefined();
  });
  it('maps existing number values for proven ordinary-word edits in a 100k ordered list', () => {
    const source =
      Array.from(
        { length: 2500 },
        (_, i) => `1. row${i} words more text keeps this item ordinary`,
      ).join('\n') + '\n\nend';
    expect(source.length).toBeGreaterThan(100000);
    const before = create(source),
      oldValue = before.field(listNumberState).index.iter().value;
    const at = source.indexOf('words') + 2,
      after = before.update({ changes: { from: at, insert: 'x' } }).state;
    expect(after.field(listNumberState).index.iter().value).toBe(oldValue);
    expect(after.field(listNumberState).changedRanges).toEqual([]);
    expect(entries(after)).toHaveLength(2500);
  });
  it('maps completed paragraph edges without extending the proof to delimiters or changed containers', () => {
    for (const at of [3, 8]) {
      const before = create('1. alpha\n1. beta\n\nend'),
        previous = before.field(listNumberState).index.iter().value;
      const after = before.update({ changes: { from: at, insert: 'x' } }).state;
      expect(after.field(listNumberState).index.iter().value).toBe(previous);
      expect(after.field(listNumberState).changedRanges).toEqual([]);
      expect(entries(after).map((entry) => entry[2])).toEqual(['1.', '2.']);
    }
    const before = create('1. a\n1. b\n\nend'),
      after = before.update({ changes: { from: 3, to: 4, insert: '' } }).state;
    expect(entries(after).map((entry) => entry[2])).toEqual(['1.', '2.']);
  });
  it('matches a fresh index through 400 seeded structural and text edits', () => {
    let state = create(
        '3. one\n1. two\n   1. child\n   1. child\n1. third\n\n> 7. quote\n> 1. quote\n\nend',
      ),
      seed = 0x154745;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let step = 0; step < 400; step++) {
      const from = random() % (state.doc.length + 1),
        insert = ['x', '1. ', '\n', '> ', '😀', '7', ''][random() % 7]!;
      state = state.update({
        changes: { from, to: Math.min(state.doc.length, from + (random() % 3)), insert },
      }).state;
      const expected = buildListNumberIndex(
          state.doc,
          syntaxTree(state),
          state.field(listNumberState).parsedTo,
        ),
        actual = state.field(listNumberState).index,
        snapshot = (index: typeof actual) => {
          const values: Array<[number, number, string]> = [];
          for (const cursor = index.iter(); cursor.value; cursor.next())
            values.push([cursor.from, cursor.to, cursor.value.label]);
          return values;
        };
      expect(snapshot(actual), `step ${step}`).toEqual(snapshot(expected));
    }
  });
});
