import { StateField } from '@codemirror/state';
import { language, syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import type { EditorState, Transaction } from '@codemirror/state';
import { isFixedMarkdownGrammar } from './markdown-parser';
import type { Tree } from '@lezer/common';
import {
  buildReferenceIndex,
  updateReferenceIndex,
  changedReferenceLabels,
  type ReferenceIndex,
} from '../../shared/markdown/references';
import type { SourceRange } from '../../shared/markdown/inline-types';

export function parsedThrough(state: EditorState, tree: Tree): number {
  let low = 0,
    high = Math.min(state.doc.length, tree.length);
  if (syntaxTreeAvailable(state, high)) return high;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (syntaxTreeAvailable(state, middle)) low = middle;
    else high = middle - 1;
  }
  return low;
}

export function completeFixedSemanticTrees(
  transaction: Transaction,
  oldParsedTo: number,
  parsedTo: number,
): boolean {
  const parser = transaction.state.facet(language)?.parser;
  return (
    oldParsedTo >= transaction.startState.doc.length &&
    parsedTo >= transaction.state.doc.length &&
    parser === transaction.startState.facet(language)?.parser &&
    isFixedMarkdownGrammar(parser)
  );
}

interface ReferenceState {
  index: ReferenceIndex;
  tree: Tree;
  parsedTo: number;
  changedUses: readonly SourceRange[];
}

export const referenceState = StateField.define<ReferenceState>({
  create(state) {
    const tree = syntaxTree(state),
      parsedTo = parsedThrough(state, tree);
    return {
      index: buildReferenceIndex(state.doc, tree, parsedTo),
      tree,
      parsedTo,
      changedUses: [],
    };
  },
  update(previous, transaction) {
    const tree = syntaxTree(transaction.state),
      parsedTo = parsedThrough(transaction.state, tree);
    if (!transaction.docChanged && previous.tree === tree && previous.parsedTo === parsedTo)
      return previous;
    const index = transaction.docChanged
      ? updateReferenceIndex(
          previous.index,
          transaction.startState.doc,
          previous.tree,
          transaction.state.doc,
          tree,
          transaction.changes,
          parsedTo,
          completeFixedSemanticTrees(transaction, previous.parsedTo, parsedTo),
        )
      : buildReferenceIndex(transaction.state.doc, tree, parsedTo);
    const labels = changedReferenceLabels(previous.index, index);
    return { index, tree, parsedTo, changedUses: index.dependents(labels) };
  },
});
