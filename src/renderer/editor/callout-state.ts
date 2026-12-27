import { StateField } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { Tree } from '@lezer/common';
import {
  buildCalloutIndex,
  updateCalloutIndex,
  changedCalloutContexts,
  type CalloutIndex,
} from '../../shared/markdown/callouts';
import { completeFixedSemanticTrees, parsedThrough } from './reference-state';

interface CalloutState {
  index: CalloutIndex;
  tree: Tree;
  parsedTo: number;
}
export const calloutState = StateField.define<CalloutState>({
  create(state) {
    const tree = syntaxTree(state),
      parsedTo = parsedThrough(state, tree);
    return { index: buildCalloutIndex(state.doc, tree, parsedTo), tree, parsedTo };
  },
  update(previous, transaction) {
    const tree = syntaxTree(transaction.state),
      parsedTo = parsedThrough(transaction.state, tree);
    if (!transaction.docChanged && previous.tree === tree && previous.parsedTo === parsedTo)
      return previous;
    if (transaction.docChanged)
      return {
        tree,
        parsedTo,
        index: updateCalloutIndex(
          previous.index,
          transaction.startState.doc,
          previous.tree,
          transaction.state.doc,
          tree,
          transaction.changes,
          parsedTo,
          completeFixedSemanticTrees(transaction, previous.parsedTo, parsedTo),
        ),
      };
    const index = buildCalloutIndex(transaction.state.doc, tree, parsedTo);
    // Background completion can reveal a previously unknown enclosing block.
    return {
      index: {
        ...index,
        changedRanges: changedCalloutContexts(
          previous.index.contexts,
          index.contexts,
          transaction.state.doc.length,
        ),
      },
      tree,
      parsedTo,
    };
  },
});
