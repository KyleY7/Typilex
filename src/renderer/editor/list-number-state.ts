import { StateField } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { Tree } from '@lezer/common';
import {
  buildListNumberIndex,
  changedListNumbers,
  type ListNumberIndex,
} from '../../shared/markdown/list-numbering';
import { unchangedListStructureRanges } from '../../shared/markdown/semantic-ranges';
import type { SourceRange } from '../../shared/markdown/inline-types';
import { completeFixedSemanticTrees, parsedThrough } from './reference-state';
interface ListNumberState {
  index: ListNumberIndex;
  tree: Tree;
  parsedTo: number;
  changedRanges: readonly SourceRange[];
}
export const listNumberState = StateField.define<ListNumberState>({
  create(state) {
    const tree = syntaxTree(state),
      parsedTo = parsedThrough(state, tree);
    return {
      index: buildListNumberIndex(state.doc, tree, parsedTo),
      tree,
      parsedTo,
      changedRanges: [],
    };
  },
  update(previous, transaction) {
    const state = transaction.state,
      tree = syntaxTree(state),
      parsedTo = parsedThrough(state, tree);
    if (!transaction.docChanged && tree === previous.tree && parsedTo === previous.parsedTo)
      return previous;
    const mapped = previous.index.map(transaction.changes);
    if (
      transaction.docChanged &&
      completeFixedSemanticTrees(transaction, previous.parsedTo, parsedTo) &&
      unchangedListStructureRanges(
        transaction.startState.doc,
        previous.tree,
        state.doc,
        tree,
        transaction.changes,
        true,
      )
    )
      return { index: mapped, tree, parsedTo, changedRanges: [] };
    const index = buildListNumberIndex(state.doc, tree, parsedTo);
    return {
      index,
      tree,
      parsedTo,
      changedRanges: changedListNumbers(mapped, index, state.doc.length),
    };
  },
});
