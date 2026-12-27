import { EditorView, type ViewUpdate } from '@codemirror/view';

/** Run after CM's DOM update, never from the view plugin's write phase. */
export function flushKeyboardGeometry(update: ViewUpdate, previewComposing: boolean): void {
  const { view } = update;
  if (
    (!update.docChanged && !update.selectionSet) ||
    previewComposing ||
    view.compositionStarted ||
    view.composing ||
    !view.hasFocus ||
    !view.inView ||
    !update.transactions.some(
      (transaction) =>
        transaction.isUserEvent('input.type') ||
        transaction.isUserEvent('delete') ||
        (transaction.isUserEvent('select') && !transaction.isUserEvent('select.pointer')),
    )
  )
    return;
  // This public block query synchronizes pending CM measurement and selection
  // drawing without performing another bidi/glyph-coordinate read afterward.
  view.lineBlockAtHeight(0);
}

export const keyboardGeometry = (
  composing: (update: ViewUpdate) => boolean,
): ReturnType<typeof EditorView.updateListener.of> =>
  EditorView.updateListener.of((update) => flushKeyboardGeometry(update, composing(update)));
