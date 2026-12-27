import {
  EditorSelection,
  StateEffect,
  StateField,
  type Extension,
  type Text,
} from '@codemirror/state';
import { forceParsing, syntaxTreeAvailable } from '@codemirror/language';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { outlineState } from './outline-state';

const requestHeading = StateEffect.define<string>();
export const setOutlineSidebar = StateEffect.define<boolean>();
export const outlineSidebarState = StateField.define<boolean>({
  create: () => false,
  update(value, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setOutlineSidebar)) value = effect.value;
    return value;
  },
});
function navigate(view: EditorView, fragment: string): boolean {
  const target = view.state.field(outlineState).index.target(fragment);
  if (!target) return false;
  view.dispatch({
    selection: EditorSelection.cursor(target.from),
    scrollIntoView: true,
    userEvent: 'select.heading',
  });
  view.focus();
  return true;
}
export function revealHeading(view: EditorView, fragment: string): boolean {
  if (!fragment.startsWith('#') || fragment.length < 2) return false;
  try {
    decodeURIComponent(fragment.slice(1));
  } catch {
    return false;
  }
  if (navigate(view, fragment)) return true;
  if (syntaxTreeAvailable(view.state, view.state.doc.length)) return false;
  view.dispatch({ effects: requestHeading.of(fragment) });
  return true;
}

/** Only explicit global consumers request the suffix, in small idle-time slices. */
export function completeOutline(blocked: (view: EditorView) => boolean): Extension {
  return [
    outlineSidebarState,
    ViewPlugin.fromClass(
      class {
        timer: ReturnType<typeof setTimeout> | undefined;
        pending: { fragment: string; doc: Text } | undefined;
        constructor(readonly view: EditorView) {
          this.schedule();
        }
        needsWork(): boolean {
          return (
            !!this.pending ||
            (!!(
              this.view.state.field(outlineSidebarState) ||
              this.view.state.field(outlineState).index.directories.size
            ) &&
              !syntaxTreeAvailable(this.view.state, this.view.state.doc.length))
          );
        }
        schedule(delay = 120): void {
          if (this.timer !== undefined || !this.needsWork()) return;
          this.timer = setTimeout(() => {
            this.timer = undefined;
            if (!this.needsWork()) return;
            if (this.view.composing || this.view.compositionStarted || blocked(this.view)) {
              this.schedule();
              return;
            }
            if (!syntaxTreeAvailable(this.view.state, this.view.state.doc.length))
              forceParsing(this.view, this.view.state.doc.length, 4);
            const pending = this.pending;
            if (pending && syntaxTreeAvailable(this.view.state, this.view.state.doc.length)) {
              this.pending = undefined;
              if (pending.doc === this.view.state.doc) navigate(this.view, pending.fragment);
            }
            this.schedule(24);
          }, delay);
        }
        update(update: ViewUpdate): void {
          if (update.selectionSet) this.pending = undefined;
          if (update.docChanged) {
            this.pending = undefined;
            if (this.timer !== undefined) clearTimeout(this.timer);
            this.timer = undefined;
          }
          for (const transaction of update.transactions)
            for (const effect of transaction.effects)
              if (effect.is(requestHeading))
                this.pending = { fragment: effect.value, doc: update.state.doc };
          if (!this.needsWork()) {
            if (this.timer !== undefined) clearTimeout(this.timer);
            this.timer = undefined;
            return;
          }
          this.schedule();
        }
        destroy(): void {
          if (this.timer !== undefined) clearTimeout(this.timer);
        }
      },
    ),
  ];
}

export function bindDirectoryButton(
  button: HTMLButtonElement,
  view: EditorView,
  anchor: string,
  blocked: (view: EditorView) => boolean,
): void {
  const unavailable = () =>
    !button.isConnected ||
    !view.contentDOM.contains(button) ||
    view.composing ||
    view.compositionStarted ||
    blocked(view);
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
    if (!unavailable()) revealHeading(view, '#' + encodeURIComponent(anchor));
  });
}
