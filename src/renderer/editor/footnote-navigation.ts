import {
  EditorSelection,
  Prec,
  StateEffect,
  StateField,
  type ChangeDesc,
  type EditorState,
  type Extension,
  type TransactionSpec,
} from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { footnoteState } from './footnote-state';
import type { SourceRange } from '../../shared/markdown/inline-types';

interface Bookmark extends SourceRange {
  label: string;
  position: number;
}
function mapped(bookmark: Bookmark, changes: ChangeDesc): Bookmark {
  return {
    label: bookmark.label,
    from: changes.mapPos(bookmark.from, 1),
    to: changes.mapPos(bookmark.to, -1),
    position: changes.mapPos(bookmark.position, 1),
  };
}
const remember = StateEffect.define<Bookmark>({ map: mapped });
const truncate = StateEffect.define<number>();
export const footnoteHistory = StateField.define<readonly Bookmark[]>({
  create: () => [],
  update(history, transaction) {
    let result = transaction.docChanged
      ? history.map((bookmark) => mapped(bookmark, transaction.changes))
      : history;
    for (const effect of transaction.effects) {
      if (effect.is(remember)) result = [...result, effect.value].slice(-100);
      else if (effect.is(truncate)) result = result.slice(0, effect.value);
    }
    return result;
  },
});

export function footnoteJumpTransaction(
  state: EditorState,
  position: number,
): TransactionSpec | undefined {
  const index = state.field(footnoteState, false)?.index,
    use = index?.useAt(position);
  if (!index || !use) return;
  const definition = index.definition(use.label);
  if (!definition) return;
  return {
    selection: EditorSelection.cursor(definition.from),
    scrollIntoView: true,
    userEvent: 'select.footnote',
    effects: remember.of({
      label: use.label,
      from: use.from,
      to: use.to,
      position: Math.max(use.from, Math.min(use.to, position)),
    }),
  };
}

export function footnoteReturnTransaction(
  state: EditorState,
  label?: string,
  occurrence?: number,
): TransactionSpec | undefined {
  const index = state.field(footnoteState, false)?.index;
  if (!index) return;
  const history = state.field(footnoteHistory, false) ?? [];
  let historyIndex = -1,
    position: number | undefined;
  for (let cursor = history.length - 1; cursor >= 0; cursor--) {
    const bookmark = history[cursor]!,
      use = index.useAt(bookmark.position);
    if (
      (label === undefined || bookmark.label === label) &&
      use?.label === bookmark.label &&
      use.from === bookmark.from &&
      use.to === bookmark.to
    ) {
      historyIndex = cursor;
      position = bookmark.position;
      break;
    }
  }
  if (label !== undefined && occurrence !== undefined) {
    const use = index.note(label)?.references[occurrence];
    position = use ? use.from + 2 : undefined;
  } else if (position === undefined && label !== undefined)
    position = index.note(label)?.references[0]?.from;
  if (position === undefined) return;
  return {
    selection: EditorSelection.cursor(position),
    scrollIntoView: true,
    userEvent: 'select.footnote',
    ...(historyIndex < 0 ? {} : { effects: truncate.of(historyIndex) }),
  };
}

function run(view: EditorView, transaction: TransactionSpec | undefined): boolean {
  if (!transaction) return false;
  view.dispatch(transaction);
  view.focus();
  return true;
}

function bind(
  button: HTMLButtonElement,
  view: EditorView,
  transaction: () => TransactionSpec | undefined,
  blocked: (view: EditorView) => boolean,
): void {
  button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  button.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  });
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (
      !button.isConnected ||
      !view.contentDOM.contains(button) ||
      view.composing ||
      view.compositionStarted ||
      blocked(view)
    )
      return;
    run(view, transaction());
  });
}

export function bindFootnoteReference(
  button: HTMLButtonElement,
  view: EditorView,
  position: () => number,
  blocked: (view: EditorView) => boolean,
): void {
  bind(button, view, () => footnoteJumpTransaction(view.state, position()), blocked);
}
export function bindFootnoteReturn(
  button: HTMLButtonElement,
  view: EditorView,
  label: string,
  occurrence: number | undefined,
  blocked: (view: EditorView) => boolean,
): void {
  bind(button, view, () => footnoteReturnTransaction(view.state, label, occurrence), blocked);
}

export function footnoteNavigation(blocked: (view: EditorView) => boolean): Extension {
  const available = (view: EditorView) =>
    !view.composing && !view.compositionStarted && !blocked(view);
  return [
    footnoteHistory,
    Prec.highest(
      keymap.of([
        {
          key: 'Alt-Enter',
          run: (view) =>
            available(view) &&
            run(view, footnoteJumpTransaction(view.state, view.state.selection.main.head)),
        },
        {
          key: 'Alt-ArrowLeft',
          run: (view) => available(view) && run(view, footnoteReturnTransaction(view.state)),
        },
      ]),
    ),
  ];
}
