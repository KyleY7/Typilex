import { StateField } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { Tree } from '@lezer/common';
import {
  buildDocumentOutline,
  updateDocumentOutline,
  type DocumentOutline,
} from '../../shared/markdown/document-outline';
import type { SourceRange } from '../../shared/markdown/inline-types';
import { completeFixedSemanticTrees, parsedThrough, referenceState } from './reference-state';

interface OutlineState {
  index: DocumentOutline;
  tree: Tree;
  parsedTo: number;
  changedRanges: readonly SourceRange[];
}
export const outlineState = StateField.define<OutlineState>({
  create(state) {
    const tree = syntaxTree(state),
      parsedTo = parsedThrough(state, tree);
    return {
      index: buildDocumentOutline(state.doc, tree, parsedTo, state.field(referenceState).index),
      tree,
      parsedTo,
      changedRanges: [],
    };
  },
  update(previous, transaction) {
    const state = transaction.state,
      tree = syntaxTree(state),
      parsedTo = parsedThrough(state, tree),
      references = state.field(referenceState);
    if (!transaction.docChanged && previous.tree === tree && previous.parsedTo === parsedTo)
      return previous;
    const index = transaction.docChanged
      ? updateDocumentOutline(
          previous.index,
          transaction.startState.doc,
          previous.tree,
          state.doc,
          tree,
          transaction.changes,
          parsedTo,
          references.index,
          references.changedUses,
          completeFixedSemanticTrees(transaction, previous.parsedTo, parsedTo),
        )
      : buildDocumentOutline(state.doc, tree, parsedTo, references.index);
    // Position-only maps need no new directory DOM: buttons resolve the live anchor.
    const changedRanges =
      !index.directories.size ||
      (JSON.stringify(previous.index.entries) === JSON.stringify(index.entries) &&
        previous.parsedTo >= transaction.startState.doc.length === parsedTo >= state.doc.length)
        ? []
        : index.directoryRanges();
    return { index, tree, parsedTo, changedRanges };
  },
});
