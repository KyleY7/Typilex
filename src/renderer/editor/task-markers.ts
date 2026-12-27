import { type EditorState, type TransactionSpec } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { isolateHistory } from '@codemirror/commands';

/** Revalidate the grammar node and old state before changing exactly one character. */
export function toggleTaskTransaction(
  state: EditorState,
  from: number,
  expected?: boolean,
): TransactionSpec | undefined {
  if (state.readOnly || !Number.isInteger(from) || from < 0 || from + 3 > state.doc.length) return;
  const raw = state.doc.sliceString(from, from + 3);
  if (!/^\[[ xX]\]$/.test(raw)) return;
  const checked = raw[1] !== ' ';
  if (expected !== undefined && checked !== expected) return;
  const node = syntaxTree(state).resolveInner(from + 1, 1);
  if (node.name !== 'TaskMarker' || node.from !== from || node.to !== from + 3) return;
  const changes = state.changes({ from: from + 1, to: from + 2, insert: checked ? ' ' : 'x' });
  return {
    changes,
    selection: state.selection.map(changes),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.task',
    scrollIntoView: false,
  };
}
