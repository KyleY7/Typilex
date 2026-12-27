import { EditorState, Prec, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { deleteMarkupBackward } from '@codemirror/lang-markdown';
import {
  automaticPairs,
  pairedInputTransaction,
  deleteEmptyPairTransaction,
  enterPairedBlockTransaction,
} from './input-pairs';
import { inputOptions } from './input-options';
import { emojiCompletion } from './emoji-completion';
import { continueMarkdown, indentListTransaction } from './list-assist';
import { completionScope, guardedCompletion } from './completion-guard';
import { smartInputRuns, smartInputTransaction } from './smart-input';

export function inputAssist(composing: (view: EditorView) => boolean): Extension {
  const blocked = (view: EditorView) =>
    view.composing ||
    view.compositionStarted ||
    composing(view) ||
    view.state.readOnly ||
    !view.state.facet(EditorView.editable);
  const command =
    (plan: (state: EditorState) => TransactionSpec | false) =>
    (view: EditorView): boolean => {
      if (blocked(view)) return false;
      const spec = plan(view.state);
      if (spec === false) return false;
      if (Object.keys(spec).length) view.dispatch(spec);
      return true;
    };
  const completeEmoji = guardedCompletion(emojiCompletion, blocked);
  return [
    inputOptions,
    automaticPairs,
    smartInputRuns,
    completionScope,
    EditorState.languageData.of(() => [
      {
        autocomplete: completeEmoji,
      },
    ]),
    Prec.high(
      EditorView.inputHandler.of((view, from, to, text) => {
        if (
          blocked(view) ||
          view.state.selection.main.from !== from ||
          view.state.selection.main.to !== to
        )
          return false;
        const spec =
          pairedInputTransaction(view.state, text) || smartInputTransaction(view.state, text);
        if (spec === false) return false;
        view.dispatch(spec);
        return true;
      }),
    ),
    Prec.high(
      keymap.of([
        { key: 'Enter', run: command(enterPairedBlockTransaction) },
        {
          key: 'Enter',
          run: (view) =>
            !blocked(view) && view.state.field(inputOptions).listAssist && continueMarkdown(view),
        },
        { key: 'Backspace', run: command(deleteEmptyPairTransaction) },
        {
          key: 'Backspace',
          run: (view) =>
            !blocked(view) &&
            view.state.field(inputOptions).listAssist &&
            deleteMarkupBackward(view),
        },
        { key: 'Tab', run: command((state) => indentListTransaction(state, true)) },
        { key: 'Shift-Tab', run: command((state) => indentListTransaction(state, false)) },
      ]),
    ),
  ];
}
