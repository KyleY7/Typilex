import { EditorSelection, type EditorState, type TransactionSpec } from '@codemirror/state';
import { indentUnit, syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { isolateHistory } from '@codemirror/commands';
import { insertNewlineContinueMarkupCommand } from '@codemirror/lang-markdown';
import { IterMode, type SyntaxNode } from '@lezer/common';
import { inputOptions } from './input-options';
import { generationOptions } from './generation-options';
import type { StateCommand } from '@codemirror/state';
import { sourceContinuationPrefix } from './source-prefix';

const continueMarkup = insertNewlineContinueMarkupCommand({ nonTightLists: false });
export const continueMarkdown: StateCommand = ({ state, dispatch }) => {
  const allOne = state.facet(generationOptions).orderedStyle === 'one';
  const ordered = state.selection.ranges.flatMap((range) => {
    const item = itemAt(state, range.head);
    if (!item || item.parent?.name !== 'OrderedList') return [];
    const task = item.getChild('Task')?.getChild('TaskMarker'),
      mark = item.getChild('ListMark');
    if (!mark) return [];
    const line = state.doc.lineAt(range.head);
    return [
      {
        item,
        mark,
        head: range.head,
        line,
        task: task && range.head >= task.to ? task : null,
        empty:
          !!task &&
          task.to <= range.head &&
          state.doc.lineAt(task.from).number === line.number &&
          !state.doc.sliceString(task.to, range.head).trim(),
      },
    ];
  });
  const exitingTask = ordered.some((context) => context.empty);
  if (
    !allOne &&
    !ordered.some(
      (context) =>
        context.task ||
        Number.parseInt(state.doc.sliceString(context.mark.from, context.mark.to), 10) >=
          999_999_999,
    ) &&
    !(ordered.length && state.selection.ranges.length > 1)
  )
    return continueMarkup({ state, dispatch });
  return continueMarkup({
    state,
    dispatch(transaction) {
      const fixes: Array<{ from: number; to: number; insert: string }> = [];
      const insertedBefore = new Map<number, number>();
      transaction.changes.iterChanges((from, to, fromB, toB, inserted) => {
        const old = state.doc.sliceString(from, to),
          text = inserted.toString();
        const node = syntaxTree(state).resolveInner(from, 1);
        // Upstream may renumber later siblings. The all-1 strategy creates only
        // its new marker and leaves existing source numbering untouched.
        if (
          (allOne || exitingTask) &&
          /^\d+$/.test(old) &&
          /^\d+$/.test(text) &&
          node.name === 'ListMark' &&
          node.from === from &&
          node.to - 1 === to
        )
          fixes.push({ from: fromB, to: toB, insert: old });
        const context = ordered.find((context) => from <= context.head && to >= context.head);
        if (context?.empty) return;
        const marker = /(^|\n)([ \t>]*)(\d{1,10})([.)])([ \t]+(?:\[[ xX]\][ \t]*)?)$/.exec(text);
        const list = context?.item.parent;
        const nextNumber = marker
          ? Number(marker[3]) + (list ? (insertedBefore.get(list.from) ?? 0) : 0)
          : 0;
        const desired = String(allOne || nextNumber > 999_999_999 ? 1 : nextNumber);
        if (marker && marker[3] !== desired) {
          const start = fromB + marker.index + marker[1]!.length + marker[2]!.length;
          fixes.push({ from: start, to: start + marker[3]!.length, insert: desired });
        }
        if (marker && list) insertedBefore.set(list.from, (insertedBefore.get(list.from) ?? 0) + 1);
        if (context?.task && marker && !/\[[ xX]\]/.test(marker[5]!))
          fixes.push({ from: toB, to: toB, insert: '[ ] ' });
      });
      for (const context of ordered.filter((context) => context.empty)) {
        let parent: SyntaxNode | null = context.item.parent;
        while (parent && parent.name !== 'ListItem') parent = parent.parent;
        let insert = state.doc.sliceString(context.line.from, context.mark.from);
        const parentMark = parent?.getChild('ListMark');
        if (parent && parentMark) {
          const prefix = sourceContinuationPrefix(state, parent, parentMark.from);
          const raw = state.doc.sliceString(parentMark.from, parentMark.to),
            number = Number.parseInt(raw, 10);
          insert =
            prefix +
            (/^\d/.test(raw)
              ? String(allOne || number >= 999_999_999 ? 1 : number + 1) + raw.at(-1)!
              : raw) +
            ' ' +
            (parent.getChild('Task') ? '[ ] ' : '');
        }
        fixes.push({
          from: transaction.changes.mapPos(context.line.from, -1),
          to: transaction.changes.mapPos(context.head, 1),
          insert,
        });
      }
      if (!fixes.length) {
        dispatch(transaction);
        return;
      }
      const correction = transaction.state.changes(fixes.sort((a, b) => a.from - b.from));
      dispatch(
        state.update({
          changes: transaction.changes.compose(correction),
          selection: EditorSelection.create(
            transaction.newSelection.ranges.map((range) =>
              EditorSelection.cursor(correction.mapPos(range.head, 1)),
            ),
            transaction.newSelection.mainIndex,
          ),
          scrollIntoView: true,
          userEvent: 'input',
          annotations: isolateHistory.of('full'),
        }),
      );
    },
  });
};
const opaque = new Set([
  'FencedCode',
  'CodeBlock',
  'InlineCode',
  'HTMLBlock',
  'Frontmatter',
  'BlockMath',
  'Table',
]);
function itemAt(state: EditorState, position: number): SyntaxNode | undefined {
  if (!syntaxTreeAvailable(state, position)) return;
  for (
    let node: SyntaxNode | null = syntaxTree(state).cursorAt(
      position,
      -1,
      IterMode.IgnoreMounts,
    ).node;
    node;
    node = node.parent
  ) {
    if (opaque.has(node.name)) return;
    if (node.name === 'ListItem') return node;
  }
}
/** Indent selected items together with their continuations and children, once per physical line. */
export function indentListTransaction(
  state: EditorState,
  forward: boolean,
): TransactionSpec | false {
  if (state.readOnly || !state.field(inputOptions).listAssist) return false;
  const lines = new Set<number>();
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from),
      last = state.doc.lineAt(range.empty ? range.to : Math.max(range.from, range.to - 1));
    for (let number = first.number; number <= last.number; number++) {
      const line = state.doc.line(number),
        at = range.empty
          ? range.head
          : Math.max(
              line.from,
              Math.min(line.to, line.from + (line.text.match(/^\s*/)?.[0].length ?? 0) + 1),
            );
      const item = itemAt(state, at);
      if (!item) return false;
      const start = state.doc.lineAt(item.from).number,
        end = state.doc.lineAt(Math.max(item.from, item.to - 1)).number;
      for (let included = start; included <= end; included++) lines.add(included);
    }
  }
  const unit = state.facet(indentUnit);
  const specs = [...lines]
    .sort((a, b) => a - b)
    .flatMap((number) => {
      const line = state.doc.line(number),
        prefix = line.text.match(/^(?: {0,3}>[ \t]?)+/)?.[0].length ?? 0;
      if (forward) return [{ from: line.from + prefix, insert: unit }];
      const spaces = line.text.slice(prefix).match(/^(?:\t| +)/)?.[0] ?? '';
      const count = spaces.startsWith('\t') ? 1 : Math.min(unit.length, spaces.length);
      return count
        ? [{ from: line.from + prefix, to: line.from + prefix + count, insert: '' }]
        : [];
    });
  if (!specs.length) return {};
  const changes = state.changes(specs);
  return {
    changes,
    selection: EditorSelection.create(
      state.selection.ranges.map((range) => range.map(changes)),
      state.selection.mainIndex,
    ),
    scrollIntoView: true,
    userEvent: forward ? 'input.indent.list' : 'delete.indent.list',
    annotations: isolateHistory.of('full'),
  };
}
