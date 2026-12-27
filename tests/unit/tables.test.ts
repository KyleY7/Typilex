import { describe, expect, it } from 'vitest';
import { Text } from '@codemirror/state';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import {
  navigateTableCell,
  tableAt,
  tableSource,
  type TableNavigation,
} from '../../src/renderer/editor/tables';

function fixture(source: string, position = 0) {
  const doc = Text.of(source.split('\n'));
  const tree = createMarkdownSupport().language.parser.parse(source);
  const table = tableAt(doc, tree, position);
  expect(table, tree.toString()).toBeDefined();
  return { doc, tree, table: table! };
}

function contents(source: string) {
  const { doc, table } = fixture(source);
  return [table.header, ...table.rows].map((row) =>
    row.cells.map((cell) => doc.sliceString(cell.from, cell.to)),
  );
}

function apply(source: string, navigation: TableNavigation) {
  const change = navigation.change;
  return change ? source.slice(0, change.from) + change.insert + source.slice(change.from) : source;
}

describe('canonical table source coordinates', () => {
  it('keeps hand-authored UTF-16 content, padding and delimiter ranges', () => {
    const { doc, table } = fixture('| 😀 | 中 |\n| -- | -- |\n| x | y |');
    expect(table.header.cells).toEqual([
      { from: 2, to: 4, rawFrom: 1, rawTo: 5, column: 0, missing: false },
      { from: 7, to: 8, rawFrom: 6, rawTo: 9, column: 1, missing: false },
    ]);
    expect(table.delimiter).toMatchObject({ from: 11, to: 22, prefix: '' });
    expect(table.delimiter.cells.map((cell) => [cell.from, cell.to])).toEqual([
      [13, 15],
      [18, 20],
    ]);
    expect(doc.sliceString(table.from, table.to)).toBe(doc.toString());
    expect(table.columns).toBe(2);
    expect(table.alignments).toEqual([null, null]);
  });

  it('retains zero-width empty cells and every explicit surplus cell', () => {
    const { table } = fixture('|  | 文 |\n| - | - |\n| | x | extra |');
    expect(table.header.cells[0]).toEqual({
      from: 3,
      to: 3,
      rawFrom: 1,
      rawTo: 3,
      column: 0,
      missing: false,
    });
    expect(table.rows[0]!.cells).toHaveLength(3);
    expect(table.rows[0]!.cells[0]!.missing).toBe(false);
  });

  it.each([
    [
      'A | B\n- | -\nx | y',
      [
        ['A', 'B'],
        ['x', 'y'],
      ],
    ],
    [
      '| A | B\n- | - |\nx | y |',
      [
        ['A', 'B'],
        ['x', 'y'],
      ],
    ],
    [
      String.raw`| A | B |
| - | - |
| x\|y | z |`,
      [
        ['A', 'B'],
        [String.raw`x\|y`, 'z'],
      ],
    ],
    [
      '| A | B |\n| - | - |\n| `x\\|y` | z |',
      [
        ['A', 'B'],
        ['`x\\|y`', 'z'],
      ],
    ],
    [
      'A | B\n- | -\n`x|y` | z',
      [
        ['A', 'B'],
        ['`x', 'y`', 'z'],
      ],
    ],
    [
      String.raw`A | B
- | -
x\\|y | z`,
      [
        ['A', 'B'],
        [String.raw`x\\`, 'y', 'z'],
      ],
    ],
    [
      String.raw`A | B
- | -
x\\\|y | z`,
      [
        ['A', 'B'],
        [String.raw`x\\\|y`, 'z'],
      ],
    ],
  ])('uses parser separators for %s', (source, expected) => {
    expect(contents(source)).toEqual(expected);
  });

  it('reads four alignments without changing the delimiter source', () => {
    const source = '| A | B | C | D |\n| - | :- | -: | :-: |';
    const { table, doc } = fixture(source);
    expect(table.alignments).toEqual([null, 'left', 'right', 'center']);
    expect(doc.sliceString(table.delimiter.from, table.delimiter.to)).toBe('| - | :- | -: | :-: |');
    expect(table.rows).toEqual([]);
  });

  it.each(['> A | B\n> - | -\n> x | y', '- A | B\n  - | -\n  x | y'])(
    'retains nested prefixes in %s',
    (source) => {
      const { table, doc, tree } = fixture(source);
      expect(table.header.cells[0]!.from).toBe(2);
      expect(table.header.prefix).toBe(source.startsWith('>') ? '> ' : '- ');
      expect(table.rows[0]!.prefix).toBe(source.startsWith('>') ? '> ' : '  ');
      expect(doc.sliceString(table.rows[0]!.cells[1]!.from, table.rows[0]!.cells[1]!.to)).toBe('y');
      expect(tableAt(doc, tree, 0)).toEqual(table);
    },
  );

  it('represents implicit missing cells without discarding short or surplus row source', () => {
    const source = 'A | B\n- | -\nx\ny | z | extra';
    const { table, doc } = fixture(source);
    expect(table.rows[0]!.cells.map((cell) => cell.missing)).toEqual([false, true]);
    expect(table.rows[1]!.cells).toHaveLength(3);
    expect(doc.toString()).toBe(source);
  });

  it('does not invent tables in incomplete input, fences or unparsed coverage', () => {
    for (const source of ['A | B\n- |', '```\nA | B\n- | -\n```', '| A | B |\n| - |']) {
      const doc = Text.of(source.split('\n'));
      const tree = createMarkdownSupport().language.parser.parse(source);
      expect(tableAt(doc, tree, 0)).toBeUndefined();
      expect(tableSource(doc, tree.topNode)).toBeUndefined();
    }
    const { doc, tree, table } = fixture('A | B\n- | -\nx | y');
    expect(tableAt(doc, tree, 0, table.to - 1)).toBeUndefined();
    expect(tableAt(doc, tree, -1)).toBeUndefined();
    expect(tableAt(doc, tree, doc.length + 1)).toBeUndefined();
    const full = Text.of('A | B\n- | -\nx | y\nz | w'.split('\n'));
    const prefix = createMarkdownSupport().language.parser.parse('A | B\n- | -\nx | y');
    expect(tableAt(full, prefix, 2)).toBeUndefined();
  });

  it('resolves only the table owning the point, including source prefix and EOF', () => {
    const source = 'intro\n\nA | B\n- | -\nx | y\n\nend';
    const { doc, tree, table } = fixture(source, 7);
    expect(table.from).toBe(7);
    expect(tableAt(doc, tree, 0)).toBeUndefined();
    expect(tableAt(doc, tree, doc.length)).toBeUndefined();
    expect(tableAt(doc, tree, table.to)).toEqual(table);
  });
});

describe('table cell navigation plans', () => {
  const source = '| A | B |\n| - | - |\n| x | y |';

  it('selects actual source cells and skips the delimiter in both directions', () => {
    const { table } = fixture(source);
    expect(navigateTableCell(table, 2, true)).toEqual({ anchor: 6, head: 7 });
    expect(navigateTableCell(table, 6, true)).toEqual({ anchor: 22, head: 23 });
    expect(navigateTableCell(table, 22, false)).toEqual({ anchor: 6, head: 7 });
    expect(navigateTableCell(table, 13, true)).toEqual({ anchor: 22, head: 23 });
    expect(navigateTableCell(table, 13, false)).toEqual({ anchor: 6, head: 7 });
    expect(navigateTableCell(table, 2, false)).toEqual({ anchor: 2, head: 3 });
  });

  it('appends one blank body row at final Tab, preserving surrounding source exactly', () => {
    const full = source + '\n\nafter';
    const { table } = fixture(full);
    const plan = navigateTableCell(table, 26, true);
    expect(apply(full, plan)).toBe(source + '\n|  |  |\n\nafter');
    expect(plan.anchor).toBe(table.to + 4);
    expect(plan.head).toBe(plan.anchor);
  });

  it('appends a first data row in a header-only table', () => {
    const header = '| A | B |\n| - | - |';
    const { table } = fixture(header);
    const plan = navigateTableCell(table, 6, true);
    expect(apply(header, plan)).toBe(header + '\n|  |  |');
    expect(plan.change?.from).toBe(header.length);
  });

  it.each(['x', '| x |', '| x |  '])(
    'materializes a missing source cell in %s without rewriting the row',
    (row) => {
      const short = `A | B\n- | -\n${row}`;
      const { table } = fixture(short);
      const plan = navigateTableCell(table, table.to, true);
      expect(plan.change?.from).toBe(short.length);
      const changed = apply(short, plan);
      expect(changed.slice(0, short.length)).toBe(short);
      const next = fixture(changed);
      expect(next.table.rows[0]!.cells.map((cell) => cell.missing)).toEqual([false, false]);
      expect(plan.anchor).toBe(next.table.rows[0]!.cells[1]!.from);
      expect(plan.head).toBe(plan.anchor);
    },
  );

  it('materializes the first cell when a source row has no explicit content slots', () => {
    const short = 'A | B\n- | -\n|';
    const { table } = fixture(short);
    const plan = navigateTableCell(table, table.to, true);
    const next = fixture(apply(short, plan));
    expect(plan.anchor).toBe(next.table.rows[0]!.cells[0]!.from);
    expect(next.table.rows[0]!.cells.every((cell) => !cell.missing)).toBe(true);
  });

  it.each(['> A | B\n> - | -\n> x | y', '- A | B\n  - | -\n  x | y'])(
    'uses the continuation prefix when appending in %s',
    (nested) => {
      const { table } = fixture(nested);
      const plan = navigateTableCell(table, table.to, true);
      const prefix = nested.startsWith('>') ? '> ' : '  ';
      expect(apply(nested, plan)).toBe(nested + `\n${prefix}|  |  |`);
    },
  );
});
