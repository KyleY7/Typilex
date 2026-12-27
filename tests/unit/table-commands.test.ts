import { describe, expect, it } from 'vitest';
import { EditorState, EditorSelection } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { tableAt } from '../../src/renderer/editor/tables';
import {
  tableCommand,
  preserveTableSelections,
  type TableAction,
} from '../../src/renderer/editor/table-commands';
import { newlineEntries, preserveNewlines } from '../../src/renderer/editor/newlines';
import { parseLineEndings } from '../../src/shared/eol';

const base = '| A | B |\n| - | - |\n| x | y |\n| p | q |';
function apply(source: string, action: TableAction, row = 1, column = 0) {
  const support = createMarkdownSupport();
  const state = EditorState.create({ doc: source, extensions: [support, history()] });
  const tree = support.language.parser.parse(source);
  let position = 0;
  tree.iterate({
    enter(node) {
      if (node.name === 'Table') position = node.from;
    },
  });
  const model = tableAt(state.doc, tree, position);
  expect(model, tree.toString()).toBeDefined();
  const plan = tableCommand(state.doc, model!, action, row, column);
  const next = plan ? state.update(plan).state : state;
  return { state, next, plan, source: next.doc.toString(), model };
}

describe('local table structure commands', () => {
  it.each([
    ['row-above', 1, 0, '| A | B |\n| - | - |\n|  |  |\n| x | y |\n| p | q |'],
    ['row-below', 1, 1, '| A | B |\n| - | - |\n| x | y |\n|  |  |\n| p | q |'],
    ['row-delete', 1, 0, '| A | B |\n| - | - |\n| p | q |'],
    ['row-up', 2, 0, '| A | B |\n| - | - |\n| p | q |\n| x | y |'],
    ['row-down', 1, 0, '| A | B |\n| - | - |\n| p | q |\n| x | y |'],
    ['column-left', 1, 0, '|  | A | B |\n| - | - | - |\n|  | x | y |\n|  | p | q |'],
    ['column-right', 1, 1, '| A | B |  |\n| - | - | - |\n| x | y |  |\n| p | q |  |'],
    ['column-delete', 1, 0, '| B |\n| - |\n| y |\n| q |'],
    ['column-delete', 1, 1, '| A |\n| - |\n| x |\n| p |'],
    ['column-previous', 1, 1, '| B | A |\n| - | - |\n| y | x |\n| q | p |'],
    ['column-next', 1, 0, '| B | A |\n| - | - |\n| y | x |\n| q | p |'],
    ['align-left', 1, 1, '| A | B |\n| - | :- |\n| x | y |\n| p | q |'],
    ['align-center', 1, 1, '| A | B |\n| - | :-: |\n| x | y |\n| p | q |'],
    ['align-right', 1, 1, '| A | B |\n| - | -: |\n| x | y |\n| p | q |'],
  ] as const)(
    '%s row %i col %i is one undo unit with exact source',
    (action, row, column, expected) => {
      const result = apply(base, action, row, column);
      expect(result.source).toBe(expected);
      expect(
        tableAt(result.next.doc, createMarkdownSupport().language.parser.parse(result.source), 0),
      ).toBeDefined();
      let restored = result.next;
      expect(
        undo({
          state: restored,
          dispatch: (transaction) => {
            restored = transaction.state;
          },
        }),
      ).toBe(true);
      expect(restored.doc.toString()).toBe(base);
    },
  );

  it.each(['row-above', 'row-below'] as const)(
    '%s on a header inserts a first body row, never a second header',
    (action) => {
      expect(apply('| A | B |\n| - | - |', action, 0, 0).source).toBe(
        '| A | B |\n| - | - |\n|  |  |',
      );
    },
  );

  it.each(['row-delete', 'row-up', 'row-down'] as const)('%s never changes a header', (action) => {
    expect(apply(base, action, 0, 0).plan).toBeNull();
  });

  it('disables row/column movement at boundaries and keeps at least one valid column', () => {
    for (const [action, row, column] of [
      ['row-up', 1, 0],
      ['row-down', 2, 0],
      ['column-previous', 1, 0],
      ['column-next', 1, 1],
    ] as const)
      expect(apply(base, action, row, column).plan).toBeNull();
    expect(apply('| A |\n| - |\n| x |', 'column-delete', 1, 0).plan).toBeNull();
  });

  it('moves the column alignment with header and body content', () => {
    const source = '| A | B |\n| :-- | --: |\n| x | y |';
    const result = apply(source, 'column-next', 1, 0);
    expect(result.source).toBe('| B | A |\n| --: | :-- |\n| y | x |');
    expect(
      tableAt(result.next.doc, createMarkdownSupport().language.parser.parse(result.source), 0)!
        .alignments,
    ).toEqual(['right', 'left']);
  });

  it.each([0, 1])(
    'deleting column %i preserves a one-column table without original outer pipes',
    (column) => {
      const result = apply('A | B\n- | -\nx | y', 'column-delete', 1, column);
      const parsed = tableAt(
        result.next.doc,
        createMarkdownSupport().language.parser.parse(result.source),
        0,
      );
      expect(parsed?.columns).toBe(1);
      expect(result.source).toContain(column === 0 ? 'B' : 'A');
      expect(result.source).toContain(column === 0 ? 'y' : 'x');
    },
  );

  it('retains escaped pipes, code, padding and extra body cells while swapping columns', () => {
    const source = '| A | B |\n| - | - |\n|  `x\\|z`  | **y** |  extra  |   ';
    expect(apply(source, 'column-next', 1, 0).source).toBe(
      '| B | A |\n| - | - |\n| **y** |  `x\\|z`  |  extra  |   ',
    );
  });

  it('materializes missing cells for movement and preserves the literal existing source', () => {
    const source = 'A | B\n- | -\nx';
    const result = apply(source, 'column-next', 1, 0);
    expect(result.source).toBe(' B|A \n -|- \n|  |x');
    const parsed = tableAt(
      result.next.doc,
      createMarkdownSupport().language.parser.parse(result.source),
      0,
    );
    expect(
      parsed?.rows[0]?.cells.map((cell) => result.next.doc.sliceString(cell.from, cell.to)),
    ).toEqual(['', 'x']);
  });

  it('keeps the caret inside the surviving empty source cell after deleting a short row content column', () => {
    const result = apply('A | B\n- | -\nx', 'column-delete', 1, 0);
    const model = tableAt(
      result.next.doc,
      createMarkdownSupport().language.parser.parse(result.source),
      0,
    )!;
    expect(result.next.selection.main.head).toBe(model.rows[0]!.cells[0]!.from);
    expect(result.source).toBe(' B |\n - |\n|  |');
  });

  it('preserves nested context prefixes and following content when moving rows', () => {
    const source = '> A | B\n> - | -\n> x | y\n> p | q\n\nend';
    expect(apply(source, 'row-down', 1, 0).source).toBe(
      '> A | B\n> - | -\n> p | q\n> x | y\n\nend',
    );
  });

  it.each(['\n', ''])('deleting final data row preserves final-newline presence %j', (tail) => {
    expect(apply('| A |\n| - |\n| x |' + tail, 'row-delete', 1, 0).source).toBe(
      '| A |\n| - |' + tail,
    );
  });

  it('deletes only the table range and its terminating line break', () => {
    const source = 'before\n\n' + base + '\n\nafter';
    expect(apply(source, 'table-delete', 0, 0).source).toBe('before\n\n\nafter');
  });

  it('retains secondary reverse ranges through a structural edit', () => {
    const source = base + '\n\nafter';
    const support = createMarkdownSupport();
    const selection = EditorSelection.create(
      [EditorSelection.cursor(22), EditorSelection.range(source.length, source.length - 3)],
      0,
    );
    const state = EditorState.create({
      doc: source,
      selection,
      extensions: [support, EditorState.allowMultipleSelections.of(true)],
    });
    const model = tableAt(state.doc, support.language.parser.parse(source), 22)!;
    const spec = tableCommand(state.doc, model, 'column-left', 1, 0)!;
    const next = state.update(preserveTableSelections(selection, spec)).state;
    expect(next.selection.ranges).toHaveLength(2);
    const second = next.selection.ranges[1]!;
    expect(second.anchor).toBeGreaterThan(second.head);
    expect(next.doc.sliceString(second.from, second.to)).toBe('ter');
    expect(next.selection.mainIndex).toBe(0);
  });

  it.each(['column-left', 'column-delete', 'column-next', 'row-down', 'align-center'] as const)(
    '%s preserves every unchanged mixed-EOL boundary',
    (action) => {
      const original = parseLineEndings('| A | B |\r\n| - | - |\r| x | y |\n| p | q |');
      const support = createMarkdownSupport();
      let state = EditorState.create({
        doc: original.text,
        extensions: [
          support,
          history(),
          preserveNewlines(original.newlines, original.defaultLineEnding),
        ],
      });
      const model = tableAt(state.doc, support.language.parser.parse(original.text), 0)!;
      state = state.update(tableCommand(state.doc, model, action, 1, 0)!).state;
      expect(newlineEntries(state).map((entry) => entry.ending)).toEqual(['CRLF', 'CR', 'LF']);
      expect(
        undo({
          state,
          dispatch: (transaction) => {
            state = transaction.state;
          },
        }),
      ).toBe(true);
      expect(state.doc.toString()).toBe(original.text);
      expect(newlineEntries(state)).toEqual(original.newlines);
    },
  );
});
