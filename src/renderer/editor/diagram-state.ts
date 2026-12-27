import { StateEffect, StateField } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { Tree } from '@lezer/common';
import {
  buildDiagramIndex,
  updateDiagramIndex,
  type DiagramIndex,
} from '../../shared/markdown/diagram-source';
import { completeFixedSemanticTrees, parsedThrough } from './reference-state';
import { syntaxOptions } from './syntax-options';
export const setDiagramsEnabled = StateEffect.define<boolean>();
export const diagramLayoutChanged = StateEffect.define<void>();
interface DiagramState {
  index: DiagramIndex;
  tree: Tree;
  parsedTo: number;
  documentIdentity: object;
  enabled: boolean;
  requestedEnabled: boolean;
}
export const diagramState = StateField.define<DiagramState>({
  create(state) {
    const tree = syntaxTree(state),
      parsedTo = parsedThrough(state, tree);
    return {
      index: buildDiagramIndex(state.doc, tree, parsedTo),
      tree,
      parsedTo,
      documentIdentity: {},
      enabled: state.facet(syntaxOptions).diagrams,
      requestedEnabled: true,
    };
  },
  update(previous, transaction) {
    const tree = syntaxTree(transaction.state),
      parsedTo = parsedThrough(transaction.state, tree);
    let requestedEnabled = previous.requestedEnabled;
    for (const effect of transaction.effects)
      if (effect.is(setDiagramsEnabled)) requestedEnabled = effect.value;
    const enabled = requestedEnabled && transaction.state.facet(syntaxOptions).diagrams;
    if (!transaction.docChanged && tree === previous.tree && parsedTo === previous.parsedTo)
      return enabled === previous.enabled && requestedEnabled === previous.requestedEnabled
        ? previous
        : { ...previous, enabled, requestedEnabled };
    return {
      index: transaction.docChanged
        ? updateDiagramIndex(
            previous.index,
            transaction.startState.doc,
            previous.tree,
            transaction.state.doc,
            tree,
            transaction.changes,
            parsedTo,
            completeFixedSemanticTrees(transaction, previous.parsedTo, parsedTo),
          )
        : buildDiagramIndex(transaction.state.doc, tree, parsedTo, previous.index),
      tree,
      parsedTo,
      documentIdentity: previous.documentIdentity,
      enabled,
      requestedEnabled,
    };
  },
});
