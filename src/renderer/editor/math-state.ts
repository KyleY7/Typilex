import { StateEffect, StateField } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { Tree } from '@lezer/common';
import { buildMathIndex, updateMathIndex, type MathIndex } from '../../shared/markdown/math-source';
import { completeFixedSemanticTrees, parsedThrough } from './reference-state';
import type { MathEngine } from '../../shared/markdown/math-render';
export const setMathEngine = StateEffect.define<MathEngine>();
export const setMathNumbering = StateEffect.define<boolean>();
export const mathLayoutChanged = StateEffect.define<void>();
interface MathState {
  index: MathIndex;
  tree: Tree;
  parsedTo: number;
  documentIdentity: object;
  engine: MathEngine;
  numbering: boolean;
}
export const mathState = StateField.define<MathState>({
  create(state) {
    const tree = syntaxTree(state),
      parsedTo = parsedThrough(state, tree);
    return {
      index: buildMathIndex(state.doc, tree, parsedTo),
      tree,
      parsedTo,
      documentIdentity: {},
      engine: 'katex',
      numbering: false,
    };
  },
  update(previous, transaction) {
    const tree = syntaxTree(transaction.state),
      parsedTo = parsedThrough(transaction.state, tree);
    let { engine, numbering } = previous;
    for (const effect of transaction.effects) {
      if (effect.is(setMathEngine)) engine = effect.value;
      if (effect.is(setMathNumbering)) numbering = effect.value;
    }
    if (!transaction.docChanged && previous.tree === tree && previous.parsedTo === parsedTo)
      return engine === previous.engine && numbering === previous.numbering
        ? previous
        : { ...previous, engine, numbering };
    const index = transaction.docChanged
      ? updateMathIndex(
          previous.index,
          transaction.startState.doc,
          previous.tree,
          transaction.state.doc,
          tree,
          transaction.changes,
          parsedTo,
          completeFixedSemanticTrees(transaction, previous.parsedTo, parsedTo),
        )
      : buildMathIndex(transaction.state.doc, tree, parsedTo, previous.index);
    return {
      index,
      tree,
      parsedTo,
      documentIdentity: previous.documentIdentity,
      engine,
      numbering,
    };
  },
});
