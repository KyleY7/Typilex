import { StateField } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { Tree } from '@lezer/common';
import { completeFixedSemanticTrees, parsedThrough } from './reference-state';
import {
  buildFootnoteIndex,
  updateFootnoteIndex,
  changedFootnoteLabels,
  type FootnoteIndex,
} from '../../shared/markdown/footnotes';
import type { SourceRange } from '../../shared/markdown/inline-types';

interface FootnoteState {
  index: FootnoteIndex;
  tree: Tree;
  parsedTo: number;
  changedRanges: readonly SourceRange[];
}
export const footnoteState = StateField.define<FootnoteState>({
  create(state) {
    const tree = syntaxTree(state),
      parsedTo = parsedThrough(state, tree);
    return {
      index: buildFootnoteIndex(state.doc, tree, parsedTo),
      tree,
      parsedTo,
      changedRanges: [],
    };
  },
  update(previous, transaction) {
    const tree = syntaxTree(transaction.state),
      parsedTo = parsedThrough(transaction.state, tree);
    if (!transaction.docChanged && previous.tree === tree && previous.parsedTo === parsedTo)
      return previous;
    const index = transaction.docChanged
      ? updateFootnoteIndex(
          previous.index,
          transaction.startState.doc,
          previous.tree,
          transaction.state.doc,
          tree,
          transaction.changes,
          parsedTo,
          completeFixedSemanticTrees(transaction, previous.parsedTo, parsedTo),
        )
      : buildFootnoteIndex(transaction.state.doc, tree, parsedTo);
    return {
      index,
      tree,
      parsedTo,
      changedRanges: index.dependents(changedFootnoteLabels(previous.index, index)),
    };
  },
});
