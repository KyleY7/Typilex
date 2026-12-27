import { EditorState, Transaction, type Extension } from '@codemirror/state';
import { historyField } from '@codemirror/commands';
import type { EditorView } from '@codemirror/view';
import type { EditorSnapshot, RevisionKey } from '../../shared/recovery';
import { previewState, setSourceMode } from './live-preview/runtime';
import { formattingOptions, setFormattingOptions } from './formatting-options';
import { generationOptions, setGenerationOptions } from './generation-options';
import { inputOptions, setInputOptions } from './input-options';
import { syntaxOptions, setSyntaxOptions } from './syntax-options';
import { mathState, setMathEngine, setMathNumbering } from './math-state';
import { newlineEntries, defaultEnding } from './newlines';
import { captureHistoryEndings, restoredEndings } from './session-newlines';

const fields = { history: historyField };

export function scrollAnchor(view: EditorView): EditorSnapshot['scroll'] {
  const top = view.scrollDOM.getBoundingClientRect().top - view.documentTop;
  const line = view.lineBlockAtHeight(Math.max(0, top));
  return { anchor: line.from, offset: top - line.top, left: view.scrollDOM.scrollLeft };
}

export function captureEditor(
  key: RevisionKey,
  state: EditorState,
  scroll: EditorSnapshot['scroll'],
): EditorSnapshot {
  const { doc, selection, history } = state.toJSON(fields);
  const { engine, numbering } = state.field(mathState);
  return {
    id: key.id,
    ownershipEpoch: key.ownershipEpoch,
    revision: key.revision,
    text: doc,
    selection,
    history,
    historyEndings: captureHistoryEndings(state),
    scroll,
    newlines: newlineEntries(state),
    defaultLineEnding: state.field(defaultEnding),
    options: {
      sourceMode: state.field(previewState).sourceMode,
      engine,
      numbering,
      formatting: state.facet(formattingOptions),
      generation: state.facet(generationOptions),
      input: state.field(inputOptions),
      syntax: state.facet(syntaxOptions),
    },
  };
}

export function restoreEditor(snapshot: EditorSnapshot, extensions: Extension): EditorState {
  const { text, selection, history, options } = snapshot;
  const state = EditorState.fromJSON(
    { doc: text, selection, history },
    { extensions: [extensions, restoredEndings(snapshot.historyEndings)] },
    fields,
  );
  return state.update({
    annotations: Transaction.addToHistory.of(false),
    effects: [
      setFormattingOptions.of(options.formatting),
      setGenerationOptions.of(options.generation),
      setInputOptions.of(options.input),
      setSyntaxOptions.of(options.syntax),
      setMathEngine.of(options.engine),
      setMathNumbering.of(options.numbering),
      setSourceMode.of(options.sourceMode),
    ],
  }).state;
}
