import { ChangeSet, EditorSelection, type Text, type TransactionSpec } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import type { MarkdownTable, TableAlignment, TableRow } from './tables';

export type TableAction =
  | 'row-above'
  | 'row-below'
  | 'row-delete'
  | 'row-up'
  | 'row-down'
  | 'column-left'
  | 'column-right'
  | 'column-delete'
  | 'column-previous'
  | 'column-next'
  | 'align-left'
  | 'align-center'
  | 'align-right'
  | 'table-delete';
type Edit = { from: number; to?: number; insert: string };
type Target = { at: number; offset?: number };

/** A toolbar acts on its chosen table while unrelated selections follow the edit. */
export function preserveTableSelections(
  selection: EditorSelection,
  spec: TransactionSpec,
): TransactionSpec {
  if (selection.ranges.length < 2 || !(spec.changes instanceof ChangeSet) || !spec.selection)
    return spec;
  const target =
    spec.selection instanceof EditorSelection
      ? spec.selection.main
      : EditorSelection.range(spec.selection.anchor, spec.selection.head ?? spec.selection.anchor);
  return { ...spec, selection: selection.map(spec.changes).replaceRange(target) };
}

function finish(doc: Text, edits: Edit[], target: Target): TransactionSpec | null {
  if (!edits.length) return null;
  const changes = ChangeSet.of(
    edits.sort((a, b) => a.from - b.from),
    doc.length,
  );
  const anchor = Math.max(
    0,
    Math.min(changes.newLength, changes.mapPos(target.at, -1) + (target.offset ?? 0)),
  );
  return {
    changes,
    selection: EditorSelection.cursor(anchor),
    scrollIntoView: true,
    userEvent: 'input.table',
    annotations: isolateHistory.of('full'),
  };
}

function rowContent(doc: Text, row: TableRow): string {
  return doc.sliceString(row.from, row.to);
}
function actualCells(row: TableRow) {
  return row.cells.filter((cell) => !cell.missing);
}

function insertColumn(
  row: TableRow,
  column: number,
  delimiter: boolean,
): { edit: Edit; point: number } {
  const actual = actualCells(row);
  const raw = delimiter ? ' - ' : '  ';
  if (column < actual.length) {
    const before = column === 0 && !row.leadingPipe ? '|' : '';
    return {
      edit: { from: actual[column]!.rawFrom, insert: before + raw + '|' },
      point: before.length + raw.length - raw.trimStart().length,
    };
  }
  const lead = row.trailingPipe ? '' : '|';
  const insert = lead + '  |'.repeat(Math.max(0, column - actual.length)) + raw + '|';
  return {
    edit: { from: row.to, insert },
    point: lead.length + Math.max(0, column - actual.length) * 3 + (delimiter ? 1 : 2),
  };
}

function deleteColumn(row: TableRow, column: number, retainPipe: boolean): Edit[] {
  const cells = actualCells(row);
  const cell = cells[column];
  if (!cell) return [];
  if (cells.length === 1) return [{ from: row.from, to: row.to, insert: '|  |' }];
  const edit: Edit =
    column < cells.length - 1
      ? { from: cell.rawFrom, to: cells[column + 1]!.rawFrom, insert: '' }
      : { from: cells[column - 1]!.rawTo, to: cell.rawTo, insert: '' };
  return retainPipe && !row.leadingPipe && !row.trailingPipe
    ? [edit, { from: row.to, insert: ' |' }]
    : [edit];
}

function moveColumn(
  doc: Text,
  row: TableRow,
  column: number,
  target: number,
): { edits: Edit[]; point: Target } {
  const cells = actualCells(row);
  const source = cells[column];
  const destination = cells[target];
  if (source && destination) {
    return {
      edits: [
        {
          from: source.rawFrom,
          to: source.rawTo,
          insert: doc.sliceString(destination.rawFrom, destination.rawTo),
        },
        {
          from: destination.rawFrom,
          to: destination.rawTo,
          insert: doc.sliceString(source.rawFrom, source.rawTo),
        },
      ],
      point: { at: destination.rawFrom, offset: source.from - source.rawFrom },
    };
  }
  const count = Math.max(cells.length, column + 1, target + 1);
  const values = Array.from({ length: count }, (_, index) =>
    cells[index] ? doc.sliceString(cells[index]!.rawFrom, cells[index]!.rawTo) : '  ',
  );
  [values[column], values[target]] = [values[target]!, values[column]!];
  const first = row.leadingPipe || !values[0]!.trim() ? '|' : '';
  const last = row.trailingPipe || !values.at(-1)!.trim() ? '|' : '';
  const suffix = row.trailingPipe
    ? doc.sliceString((cells.at(-1)?.rawTo ?? row.from) + 1, row.to)
    : '';
  const insert = first + values.join('|') + last + suffix;
  const offset =
    first.length +
    values.slice(0, target).reduce((sum, value) => sum + value.length + 1, 0) +
    values[target]!.length -
    values[target]!.trimStart().length;
  return { edits: [{ from: row.from, to: row.to, insert }], point: { at: row.from, offset } };
}

/** One source transaction; copying is deliberately a separate, read-only operation. */
export function tableCommand(
  doc: Text,
  table: MarkdownTable,
  action: TableAction,
  rowIndex: number,
  columnIndex: number,
): TransactionSpec | null {
  const rows = [table.header, ...table.rows];
  const row = rows[rowIndex];
  if (!row || columnIndex < 0 || columnIndex >= table.columns) return null;
  if (action === 'table-delete')
    return finish(
      doc,
      [{ from: table.from, to: table.to < doc.length ? table.to + 1 : table.to, insert: '' }],
      { at: table.from },
    );
  if (action === 'row-above' || action === 'row-below') {
    const reference = rowIndex === 0 ? table.delimiter : row;
    const prefix = rowIndex === 0 ? (table.rows[0]?.prefix ?? table.delimiter.prefix) : row.prefix;
    const text = `${prefix}|${'  |'.repeat(table.columns)}`;
    const before = action === 'row-above' && rowIndex > 0;
    const at = before ? row.lineFrom : reference.to < doc.length ? reference.to + 1 : reference.to;
    const insert = before || reference.to < doc.length ? text + '\n' : '\n' + text;
    const offset = (insert.startsWith('\n') ? 1 : 0) + prefix.length + 3 + columnIndex * 3;
    return finish(doc, [{ from: at, insert }], { at, offset });
  }
  if (action === 'row-delete') {
    if (rowIndex === 0) return null;
    const from = row.to === doc.length ? row.lineFrom - 1 : row.lineFrom;
    const to = row.to < doc.length ? row.to + 1 : row.to;
    const neighbor = rows[rowIndex + 1] ?? rows[rowIndex - 1]!;
    return finish(doc, [{ from, to, insert: '' }], {
      at: neighbor.cells[Math.min(columnIndex, neighbor.cells.length - 1)]!.from,
    });
  }
  if (action === 'row-up' || action === 'row-down') {
    const next = rowIndex + (action === 'row-up' ? -1 : 1);
    if (rowIndex === 0 || next < 1 || next >= rows.length) return null;
    const other = rows[next]!;
    return finish(
      doc,
      [
        { from: row.from, to: row.to, insert: rowContent(doc, other) },
        { from: other.from, to: other.to, insert: rowContent(doc, row) },
      ],
      { at: other.from, offset: row.cells[columnIndex]!.from - row.from },
    );
  }
  if (action === 'column-left' || action === 'column-right') {
    const column = columnIndex + (action === 'column-right' ? 1 : 0);
    const edits: Edit[] = [];
    let point: Target | undefined;
    for (const candidate of [table.header, table.delimiter, ...table.rows]) {
      const result = insertColumn(candidate, column, candidate === table.delimiter);
      edits.push(result.edit);
      if (candidate === row) point = { at: result.edit.from, offset: result.point };
    }
    return finish(doc, edits, point!);
  }
  if (action === 'column-delete') {
    if (table.columns === 1) return null;
    const edits = [table.header, table.delimiter, ...table.rows].flatMap((candidate) =>
      deleteColumn(
        candidate,
        columnIndex,
        table.columns === 2 && (candidate === table.header || candidate === table.delimiter),
      ),
    );
    const target = row.cells[columnIndex + 1] ?? row.cells[columnIndex - 1]!;
    if (actualCells(row).length === 1 && columnIndex === 0)
      return finish(doc, edits, { at: row.from, offset: 3 });
    return finish(doc, edits, { at: target.from });
  }
  if (action === 'column-previous' || action === 'column-next') {
    const target = columnIndex + (action === 'column-previous' ? -1 : 1);
    if (target < 0 || target >= table.columns) return null;
    const edits: Edit[] = [];
    let point: Target | undefined;
    for (const candidate of [table.header, table.delimiter, ...table.rows]) {
      const result = moveColumn(doc, candidate, columnIndex, target);
      edits.push(...result.edits);
      if (candidate === row) point = result.point;
    }
    return finish(doc, edits, point!);
  }
  const alignment: TableAlignment =
    action === 'align-left' ? 'left' : action === 'align-center' ? 'center' : 'right';
  const cell = table.delimiter.cells[columnIndex]!;
  const original = doc.sliceString(cell.from, cell.to);
  const dashes = original.replace(/:/g, '');
  const insert =
    (alignment === 'left' || alignment === 'center' ? ':' : '') +
    dashes +
    (alignment === 'right' || alignment === 'center' ? ':' : '');
  if (insert === original) return null;
  return finish(doc, [{ from: cell.from, to: cell.to, insert }], {
    at: row.cells[columnIndex]!.from,
  });
}
