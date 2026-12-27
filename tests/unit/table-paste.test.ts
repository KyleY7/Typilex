import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { clipboardTable } from '../../src/renderer/editor/table-clipboard';
import { tablePasteTransaction } from '../../src/renderer/editor/table-paste';
import { newlineEntries, preserveNewlines } from '../../src/renderer/editor/newlines';
import { parseLineEndings } from '../../src/shared/eol';

function paste(
  source: string,
  input: string,
  position = source.length,
  head = position,
  readonly = false,
) {
  const state = EditorState.create({
    doc: source,
    selection: { anchor: position, head },
    extensions: [createMarkdownSupport(), history(), EditorState.readOnly.of(readonly)],
  });
  const parsed = clipboardTable(input);
  if (parsed.kind !== 'table') throw new Error('Test input is not a table');
  const result = tablePasteTransaction(state, parsed.table);
  const next = result.kind === 'transaction' ? state.update(result.spec).state : state;
  return { state, result, next, text: next.doc.toString() };
}
const base = '| A | B |\n| - | - |\n| x | y |\n| p | q |';

describe('single table paste transaction', () => {
  it.each([
    ['', 'A\tB\nx\ty', 0, '| A | B |\n| --- | --- |\n| x | y |'],
    ['beforeafter', 'A\tB', 6, 'before\n\n| A | B |\n| --- | --- |\n\nafter'],
    ['before\nafter', 'A\tB', 7, 'before\n\n| A | B |\n| --- | --- |\n\nafter'],
    [base, '甲\t乙\n丙\t丁', base.indexOf('x'), '| A | B |\n| - | - |\n| 甲 | 乙 |\n| 丙 | 丁 |'],
    [
      base,
      '甲\t乙\n丙\t丁',
      base.indexOf('B'),
      '| A | 甲 | 乙 |\n| - | - | --- |\n| x | 丙 | 丁 |\n| p | q |  |',
    ],
    [
      base,
      '甲\t乙\n丙\t丁',
      base.indexOf('q'),
      '| A | B |  |\n| - | - | --- |\n| x | y |  |\n| p | 甲 | 乙 |\n|  | 丙 | 丁 |',
    ],
    ['A | B\n- | -\nx', '甲\t乙', 12, 'A | B\n- | -\n甲| 乙 |'],
    [
      '> A | B\n> - | -\n> x | y',
      '甲\t乙\n丙\t丁',
      18,
      '> A | B\n> - | -\n> 甲 | 乙\n> | 丙 | 丁 |',
    ],
    [
      '- item\n\n  A | B\n  - | -\n  x | y',
      '甲\t乙\n丙\t丁',
      26,
      '- item\n\n  A | B\n  - | -\n  甲 | 乙\n  | 丙 | 丁 |',
    ],
    [
      '| A | B |\n| - | - |\n| x | y | surplus |',
      '甲\t乙',
      22,
      '| A | B |\n| - | - |\n| 甲 | 乙 | surplus |',
    ],
  ])(
    'pastes into %j from %j with exact local source and one undo',
    (source, input, position, expected) => {
      const result = paste(source, input, position);
      expect(result.result.kind).toBe('transaction');
      expect(result.text).toBe(expected);
      const point = result.next.selection.main.head;
      expect(point).toBeGreaterThanOrEqual(0);
      expect(point).toBeLessThanOrEqual(result.text.length);
      let restored = result.next;
      expect(
        undo({
          state: restored,
          dispatch: (transaction) => {
            restored = transaction.state;
          },
        }),
      ).toBe(true);
      expect(restored.doc.toString()).toBe(source);
      expect(restored.selection.eq(result.state.selection)).toBe(true);
    },
  );

  it('keeps original cell padding and literal Markdown outside the overwritten rectangle', () => {
    const source = '| **A**  | B |\n| :-- | --: |\n|  x   | `y`  |\n| z | last |';
    const result = paste(source, 'literal *x*\t<y>', source.indexOf('x'));
    expect(result.text).toBe(
      '| **A**  | B |\n| :-- | --: |\n|  literal \\*x\\*   | &lt;y&gt;  |\n| z | last |',
    );
    expect(
      result.text.slice(result.next.selection.main.head - 9, result.next.selection.main.head),
    ).toBe('&lt;y&gt;');
  });

  it('positions the cursor at the end of the last cell in a newly appended row', () => {
    const result = paste(base, '甲\t乙\n丙\t丁', base.indexOf('q'));
    expect(
      result.text.slice(result.next.selection.main.head - 1, result.next.selection.main.head),
    ).toBe('丁');
  });

  it.each(['```ts\nA\n```', '    code', '`code`'])(
    'leaves code literal for native plain-text paste: %j',
    (source) => {
      expect(
        paste(source, 'A\tB', source.indexOf(source.includes('A') ? 'A' : 'code') + 1).result.kind,
      ).toBe('none');
    },
  );

  it('rejects cross-cell and delimiter selections without any change', () => {
    for (const [anchor, head] of [
      [base.indexOf('x'), base.indexOf('y') + 1],
      [base.indexOf('-'), base.indexOf('-')],
    ]) {
      const result = paste(base, '甲\t乙', anchor, head);
      expect(result.result.kind).toBe('error');
      expect(result.text).toBe(base);
    }
    expect(paste(base, '甲\t乙', 0, 0, true).result.kind).toBe('none');
  });

  it('reports ambiguous multiple target selections instead of dropping a cursor', () => {
    const state = EditorState.create({
      doc: base,
      selection: EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(6)]),
      extensions: [createMarkdownSupport(), EditorState.allowMultipleSelections.of(true)],
    });
    const parsed = clipboardTable('甲\t乙');
    if (parsed.kind !== 'table') throw new Error('Not a table');
    expect(tablePasteTransaction(state, parsed.table).kind).toBe('error');
    expect(state.selection.ranges).toHaveLength(2);
  });

  it('preserves old mixed EOL metadata through expansion and undo', () => {
    const raw = '| A | B |\r\n| - | - |\n| x | y |\r| p | q |';
    const parsed = parseLineEndings(raw);
    const state = EditorState.create({
      doc: parsed.text,
      selection: { anchor: parsed.text.indexOf('q') },
      extensions: [createMarkdownSupport(), history(), preserveNewlines(parsed.newlines, 'CRLF')],
    });
    const data = clipboardTable('甲\t乙\n丙\t丁');
    if (data.kind !== 'table') throw new Error('Not a table');
    const plan = tablePasteTransaction(state, data.table);
    if (plan.kind !== 'transaction') throw new Error('No transaction');
    const next = state.update(plan.spec).state;
    expect(newlineEntries(next).map((entry) => entry.ending)).toEqual(['CRLF', 'LF', 'CR', 'CRLF']);
    let restored = next;
    undo({
      state: restored,
      dispatch: (transaction) => {
        restored = transaction.state;
      },
    });
    expect(restored.doc.toString()).toBe(parsed.text);
    expect(newlineEntries(restored)).toEqual(parsed.newlines);
  });
});
