import type { Text } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';

export type TableAlignment = 'left' | 'center' | 'right' | null;

export interface TableCell {
  /** Content range, without unescaped surrounding padding. Empty cells are points. */
  from: number;
  to: number;
  /** Source between separators; preserves padding and literal Markdown. */
  rawFrom: number;
  rawTo: number;
  column: number;
  missing: boolean;
}

export interface TableRow {
  from: number;
  to: number;
  lineFrom: number;
  prefix: string;
  leadingPipe: boolean;
  trailingPipe: boolean;
  cells: TableCell[];
}

export interface MarkdownTable {
  from: number;
  to: number;
  columns: number;
  alignments: TableAlignment[];
  header: TableRow;
  delimiter: TableRow;
  rows: TableRow[];
}

function children(node: SyntaxNode): SyntaxNode[] {
  const result: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) result.push(child);
  return result;
}

/** Separator identity comes from the parser, including escaping inside code spans. */
function sourceRow(doc: Text, node: SyntaxNode, delimiter = false): TableRow {
  const nodes = children(node);
  const separators: Array<{ from: number; to: number }> = nodes.filter(
    (child) => child.name === 'TableDelimiter',
  );
  const content = nodes.filter((child) => child.name === 'TableCell');
  const raw = doc.sliceString(node.from, node.to);
  if (delimiter)
    for (let index = 0; index < raw.length; index++)
      if (raw[index] === '|')
        separators.push({ from: node.from + index, to: node.from + index + 1 });
  const leading = node.from + (/^[ \t]*/.exec(raw)?.[0].length ?? 0);
  const trailing = node.to - (/[ \t]*$/.exec(raw)?.[0].length ?? 0);
  const cells: TableCell[] = [];
  let contentIndex = 0;
  const add = (from: number, to: number): void => {
    while (content[contentIndex] && content[contentIndex]!.from < from) contentIndex++;
    const candidate = content[contentIndex];
    const parsed = candidate && candidate.to <= to ? candidate : undefined;
    if (parsed) contentIndex++;
    const empty = from + (/^[ \t]*/.exec(doc.sliceString(from, to))?.[0].length ?? 0);
    cells.push({
      from: parsed?.from ?? empty,
      to:
        parsed?.to ??
        (delimiter ? to - (/[ \t]*$/.exec(doc.sliceString(empty, to))?.[0].length ?? 0) : empty),
      rawFrom: from,
      rawTo: to,
      column: cells.length,
      missing: false,
    });
  };
  let start = node.from;
  for (let index = 0; index < separators.length; index++) {
    const separator = separators[index]!;
    if (index !== 0 || separator.from !== leading) add(start, separator.from);
    start = separator.to;
  }
  const trailingPipe = separators.at(-1)?.to === trailing;
  if (!trailingPipe || !separators.length) add(start, node.to);
  const line = doc.lineAt(node.from);
  return {
    from: node.from,
    to: node.to,
    lineFrom: line.from,
    prefix: doc.sliceString(line.from, node.from),
    leadingPipe: separators[0]?.from === leading,
    trailingPipe,
    cells,
  };
}

/** A local, read-only adapter over a complete, canonical Lezer table node. */
export function tableSource(doc: Text, node: SyntaxNode): MarkdownTable | undefined {
  if (node.name !== 'Table' || node.from < 0 || node.to > doc.length) return;
  const nodes = children(node);
  const headerNode = nodes.find((child) => child.name === 'TableHeader');
  const delimiter = nodes.find((child) => child.name === 'TableDelimiter');
  if (!headerNode || !delimiter) return;
  const header = sourceRow(doc, headerNode);
  const delimiterText = doc.sliceString(delimiter.from, delimiter.to).trim();
  const parts = delimiterText.split('|');
  if (parts[0] === '') parts.shift();
  if (parts.at(-1) === '') parts.pop();
  const alignmentCells = parts.map((part) => part.trim());
  if (
    alignmentCells.length !== header.cells.length ||
    alignmentCells.some((part) => !/^:?-+:?$/.test(part))
  )
    return;
  const alignments: TableAlignment[] = alignmentCells.map((part) =>
    part.startsWith(':')
      ? part.endsWith(':')
        ? 'center'
        : 'left'
      : part.endsWith(':')
        ? 'right'
        : null,
  );
  const rows = nodes.filter((child) => child.name === 'TableRow').map((row) => sourceRow(doc, row));
  for (const row of rows) {
    while (row.cells.length < header.cells.length)
      row.cells.push({
        from: row.to,
        to: row.to,
        rawFrom: row.to,
        rawTo: row.to,
        column: row.cells.length,
        missing: true,
      });
  }
  const first = doc.lineAt(node.from);
  const last = doc.lineAt(Math.max(node.from, node.to - 1));
  return {
    from: first.from,
    to: last.to,
    columns: header.cells.length,
    alignments,
    header,
    delimiter: sourceRow(doc, delimiter, true),
    rows,
  };
}

/** Resolve only the current logical line and its ancestors, never parse/scan all text. */
export function tableNodeAt(
  doc: Text,
  tree: Tree,
  position: number,
  parsedTo = tree.length,
): SyntaxNode | undefined {
  if (position < 0 || position > doc.length) return;
  const line = doc.lineAt(position);
  let result: SyntaxNode | undefined;
  tree.iterate({
    from: line.from,
    to: line.to,
    enter(ref) {
      if (result) return false;
      if (ref.name === 'FencedCode' || ref.name === 'CodeBlock') return false;
      if (ref.name !== 'Table') return;
      // A prefix tree ending inside this leaf cannot prove that the table ends
      // here. Never append a row in front of an unknown/unparsed continuation.
      if (ref.to >= Math.min(parsedTo, tree.length) && ref.to < doc.length) return false;
      if (ref.to <= Math.min(parsedTo, tree.length, doc.length)) {
        const from = doc.lineAt(ref.from).from;
        const to = doc.lineAt(Math.max(ref.from, ref.to - 1)).to;
        if (position >= from && position <= to) result = ref.node;
      }
      return false;
    },
  });
  return result;
}

export function tableAt(
  doc: Text,
  tree: Tree,
  position: number,
  parsedTo = tree.length,
): MarkdownTable | undefined {
  const node = tableNodeAt(doc, tree, position, parsedTo);
  return node ? tableSource(doc, node) : undefined;
}

export function tableCellAt(
  table: MarkdownTable,
  position: number,
): { row: number; column: number } {
  const rows = [table.header, ...table.rows];
  let index = rows.findIndex((row) => position >= row.lineFrom && position <= row.to);
  if (index < 0) index = 0;
  const row =
    position >= table.delimiter.from && position <= table.delimiter.to
      ? table.delimiter
      : rows[index]!;
  const actual = row.cells.filter((cell) => !cell.missing);
  const cell = actual.find((cell) => position <= cell.rawTo) ?? actual.at(-1);
  return { row: index, column: Math.min(table.columns - 1, cell?.column ?? 0) };
}

export interface TableNavigation {
  anchor: number;
  head: number;
  change?: { from: number; insert: string };
}

function selectCell(row: TableRow, cell: TableCell): TableNavigation {
  if (!cell.missing) return { anchor: cell.from, head: cell.to };
  const existing = row.cells.filter((candidate) => !candidate.missing).length;
  const lead = row.trailingPipe ? '' : ' |';
  const insert = lead + '  |'.repeat(row.cells.length - existing);
  const point = row.to + lead.length + (cell.column - existing) * 3 + 2;
  return { anchor: point, head: point, change: { from: row.to, insert } };
}

/** Selection and at most one local insertion; no source is rewritten to navigate. */
export function navigateTableCell(
  table: MarkdownTable,
  position: number,
  forward: boolean,
): TableNavigation {
  const rows = [table.header, ...table.rows];
  const flat = rows.flatMap((row) => row.cells.map((cell) => ({ row, cell })));
  const append = (): TableNavigation => {
    const prefix = table.rows.at(-1)?.prefix ?? table.delimiter.prefix;
    const insert = `\n${prefix}|${'  |'.repeat(table.columns)}`;
    const point = table.to + 1 + prefix.length + 3;
    return { anchor: point, head: point, change: { from: table.to, insert } };
  };
  if (position >= table.delimiter.from && position <= table.delimiter.to) {
    if (forward)
      return table.rows.length ? selectCell(table.rows[0]!, table.rows[0]!.cells[0]!) : append();
    return selectCell(table.header, table.header.cells.at(-1)!);
  }
  const row =
    rows.find((candidate) => position >= candidate.lineFrom && position <= candidate.to) ??
    rows[0]!;
  const actual = row.cells.filter((candidate) => !candidate.missing);
  if (!actual.length) return selectCell(row, row.cells[forward ? 0 : row.cells.length - 1]!);
  const cell = actual.find((candidate) => position <= candidate.rawTo) ?? actual.at(-1)!;
  const index = flat.findIndex((candidate) => candidate.row === row && candidate.cell === cell);
  if (forward && index === flat.length - 1) return append();
  const target = flat[Math.max(0, index + (forward ? 1 : -1))]!;
  return selectCell(target.row, target.cell);
}
