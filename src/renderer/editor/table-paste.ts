import { tr } from '../../shared/i18n';
import {
  ChangeSet,
  EditorSelection,
  Prec,
  type EditorState,
  type Extension,
  type TransactionSpec,
} from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { isolateHistory } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { syntaxOptions } from './syntax-options';
import { tableAt, tableCellAt, type MarkdownTable } from './tables';
import {
  clipboardTable,
  clipboardTableMarkdown,
  markdownCell,
  tableClipboardLimits,
  type ClipboardTable,
} from './table-clipboard';

type Edit = { from: number; to?: number; insert: string };
export type TablePasteResult =
  | { kind: 'none' }
  | { kind: 'error'; message: string }
  | { kind: 'transaction'; spec: TransactionSpec };

function transaction(
  docLength: number,
  edits: Edit[],
  target: { edit: Edit; offset: number },
): TransactionSpec {
  const changes = ChangeSet.of(
    edits.sort((a, b) => a.from - b.from),
    docLength,
  );
  // Two insertions at one boundary are concatenated in their original order.
  let preceding = 0;
  for (const edit of edits) {
    if (edit === target.edit) break;
    if (edit.from === target.edit.from) preceding += edit.insert.length;
  }
  return {
    changes,
    selection: EditorSelection.cursor(
      changes.mapPos(target.edit.from, -1) + preceding + target.offset,
    ),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.paste',
    scrollIntoView: true,
  };
}

function intoTable(
  state: EditorState,
  model: MarkdownTable,
  data: ClipboardTable,
): TablePasteResult {
  const range = state.selection.main;
  const { row: rowIndex, column } = tableCellAt(model, range.head);
  const rows = [model.header, ...model.rows];
  const cell = rows[rowIndex]!.cells[column]!;
  if (
    (range.head >= model.delimiter.from && range.head <= model.delimiter.to) ||
    (!range.empty && (range.from < cell.rawFrom || range.to > cell.rawTo))
  )
    return { kind: 'error', message: tr('请将选区放在一个表头或数据单元格内，再粘贴表格。') };
  const width = Math.max(model.columns, column + data.alignments.length);
  const height = Math.max(rows.length, rowIndex + data.rows.length);
  if (
    width > tableClipboardLimits.columns ||
    height > tableClipboardLimits.rows ||
    width * height > tableClipboardLimits.cells
  )
    return { kind: 'error', message: tr('粘贴后的表格超过 1000 行、256 列或 10000 个单元格。') };
  const edits: Edit[] = [];
  let target: { edit: Edit; offset: number } | undefined;
  const lastRow = rowIndex + data.rows.length - 1;
  const lastColumn = column + data.alignments.length - 1;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!;
    const incoming = data.rows[index - rowIndex];
    if (!incoming && width === model.columns) continue;
    const actual = row.cells.filter((candidate) => !candidate.missing);
    if (incoming)
      for (let col = column; col < column + incoming.length; col++) {
        const current = actual[col];
        if (!current) continue;
        const insert = markdownCell(incoming[col - column]!);
        const edit = { from: current.from, to: current.to, insert };
        edits.push(edit);
        if (index === lastRow && col === lastColumn) target = { edit, offset: insert.length };
      }
    const required = incoming ? Math.max(width, column + incoming.length) : width;
    if (actual.length >= required) continue;
    let insert = row.trailingPipe ? '' : '|';
    let offset = 0;
    for (let col = actual.length; col < required; col++) {
      const content = incoming?.[col - column];
      insert += ' ' + (content === undefined ? '' : markdownCell(content));
      if (index === lastRow && col === lastColumn) offset = insert.length;
      insert += ' |';
    }
    const edit = { from: row.to, insert };
    edits.push(edit);
    if (offset) target = { edit, offset };
  }
  if (width > model.columns) {
    let insert = model.delimiter.trailingPipe ? '' : '|';
    for (let col = model.columns; col < width; col++) {
      const alignment = data.alignments[col - column];
      insert += ` ${alignment === 'left' ? ':---' : alignment === 'right' ? '---:' : alignment === 'center' ? ':---:' : '---'} |`;
    }
    edits.push({ from: model.delimiter.to, insert });
  }
  if (height > rows.length) {
    const prefix = model.rows.at(-1)?.prefix ?? model.delimiter.prefix;
    let insert = '';
    let offset = 0;
    for (let index = rows.length; index < height; index++) {
      insert += `\n${prefix}|`;
      for (let col = 0; col < width; col++) {
        const content = data.rows[index - rowIndex]?.[col - column];
        insert += ' ' + (content === undefined ? '' : markdownCell(content));
        if (index === lastRow && col === lastColumn) offset = insert.length;
        insert += ' |';
      }
    }
    const edit = { from: model.to, insert };
    edits.push(edit);
    target = { edit, offset };
  }
  return target
    ? { kind: 'transaction', spec: transaction(state.doc.length, edits, target) }
    : { kind: 'none' };
}

/** One State.doc transaction; the clipboard and renderer DOM are never editable mirrors. */
export function tablePasteTransaction(state: EditorState, data: ClipboardTable): TablePasteResult {
  if (!state.facet(syntaxOptions).tables) return { kind: 'none' };
  if (state.readOnly) return { kind: 'none' };
  const tree = syntaxTree(state);
  for (const range of state.selection.ranges) {
    for (let node = tree.resolveInner(range.head, -1); node;) {
      if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'InlineCode')
        return { kind: 'none' };
      if (!node.parent) break;
      node = node.parent;
    }
  }
  if (state.selection.ranges.length !== 1)
    return { kind: 'error', message: tr('表格粘贴需要一个明确的选区；可先按 Esc 合并光标。') };
  const range = state.selection.main;
  if (range.to > tree.length && tree.length < state.doc.length)
    return { kind: 'error', message: tr('此处的语法仍在解析，请稍后粘贴表格。') };
  const model = tableAt(state.doc, tree, range.head);
  if (model) return intoTable(state, model, data);
  // A partial table must not be mistaken for ordinary text and rewritten.
  let partialTable = false;
  tree.iterate({
    from: range.from,
    to: range.to,
    enter(node) {
      if (node.name === 'Table') {
        partialTable = true;
        return false;
      }
    },
  });
  if (partialTable)
    return { kind: 'error', message: tr('请将选区放在一个单元格内，或移到表格外。') };
  const before = state.doc.sliceString(0, range.from);
  const after = state.doc.sliceString(range.to);
  const lead = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const tail = !after || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  const content = lead + clipboardTableMarkdown(data);
  const edit = { from: range.from, to: range.to, insert: content + tail };
  return {
    kind: 'transaction',
    spec: transaction(state.doc.length, [edit], { edit, offset: content.length }),
  };
}

const plainViews = new WeakMap<EditorView, number>();
export function markPlainPaste(view: EditorView) {
  if (view.hasFocus) plainViews.set(view, performance.now() + 500);
}
export function tablePaste(
  composing: (state: EditorState) => boolean,
  report: (message: string) => void,
): Extension {
  // Shift+Mod+V deliberately keeps the native plain-text path, even for TSV.
  let plain = false;
  return Prec.highest(
    EditorView.domEventHandlers({
      keydown(event) {
        plain =
          (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'v';
      },
      keyup() {
        plain = false;
      },
      blur() {
        plain = false;
      },
      paste(event, view) {
        const asPlain = plain || (plainViews.get(view) ?? 0) > performance.now();
        plainViews.delete(view);
        plain = false;
        if (asPlain || view.composing || view.compositionStarted || composing(view.state))
          return false;
        if (!view.state.facet(syntaxOptions).tables) return false;
        if (view.state.readOnly || !view.state.facet(EditorView.editable)) return true;
        if (!event.clipboardData) return false;
        const text = event.clipboardData.getData('text/plain');
        const html = event.clipboardData.getData('text/html');
        if (text && html.includes('data-typilex="markdown"')) return false;
        const parsed = clipboardTable(text, html);
        if (parsed.kind === 'none') return false;
        if (parsed.kind === 'error') {
          report(parsed.message);
          return true;
        }
        const result = tablePasteTransaction(view.state, parsed.table);
        if (result.kind === 'none') return false;
        if (result.kind === 'error') report(result.message);
        else view.dispatch(result.spec);
        return true;
      },
    }),
  );
}
