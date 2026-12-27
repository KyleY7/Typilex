import {
  EditorSelection,
  StateField,
  type EditorState,
  type TransactionSpec,
} from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { syntaxOptions } from './syntax-options';
import { formattingOptions } from './formatting-options';
import {
  insertCompletionText,
  pickedCompletion,
  currentCompletions,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';

export const completionScope = StateField.define<object>({
  create: () => ({}),
  update: (value, transaction) =>
    transaction.state.facet(syntaxOptions) === transaction.startState.facet(syntaxOptions) &&
    transaction.state.facet(formattingOptions) === transaction.startState.facet(formattingOptions)
      ? value
      : {},
});
/** Guard the public option DOM before CM's tooltip listener reads an expired list. */
export function completionOptionGuard(blocked: (view: EditorView) => boolean) {
  return (completion: Completion, state: EditorState, view: EditorView): Node => {
    const marker = view.dom.ownerDocument.createElement('span'),
      scope = state.field(completionScope);
    marker.hidden = true;
    marker.setAttribute('aria-hidden', 'true');
    queueMicrotask(() => {
      const option = marker.parentElement;
      option?.addEventListener(
        'mousedown',
        (event) => {
          if (
            !option.isConnected ||
            !view.dom.contains(option) ||
            view.state.field(completionScope) !== scope ||
            blocked(view) ||
            !currentCompletions(view.state).includes(completion)
          ) {
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        },
        true,
      );
    });
    return marker;
  };
}
/** Guard clicks as well as keyboard acceptance, including controls from an older document. */
export function guardedCompletion(
  source: (context: CompletionContext) => CompletionResult | null,
  blocked: (view: EditorView) => boolean,
  afterCompletion?: (state: EditorState) => TransactionSpec | false,
) {
  return (context: CompletionContext): CompletionResult | null => {
    if (context.view && blocked(context.view)) return null;
    const result = source(context);
    if (!result) return null;
    const scope = context.state.field(completionScope),
      expected = context.state.doc.sliceString(result.from, result.to ?? context.pos);
    return {
      ...result,
      options: result.options.map((completion) => ({
        ...completion,
        apply(view: EditorView, chosen: typeof completion, from: number, to: number) {
          if (
            blocked(view) ||
            view.state.field(completionScope) !== scope ||
            view.state.doc.sliceString(from, to) !== expected
          )
            return;
          if (typeof completion.apply === 'function') {
            completion.apply(view, chosen, from, to);
            return;
          }
          const insertion = insertCompletionText(
            view.state,
            typeof completion.apply === 'string' ? completion.apply : completion.label,
            from,
            to,
          );
          const follow = afterCompletion?.(view.state);
          view.dispatch({
            ...insertion,
            ...(follow && follow.selection instanceof EditorSelection
              ? { selection: follow.selection.map(view.state.changes(insertion.changes)) }
              : {}),
            userEvent: 'input.complete',
            annotations: pickedCompletion.of(chosen),
          });
        },
      })),
    };
  };
}
