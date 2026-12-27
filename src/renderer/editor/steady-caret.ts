import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';

// Keep CodeMirror's selection geometry and composition handling intact.
export const steadyCaret = ViewPlugin.fromClass(
  class {
    private timer?: number;

    constructor(private readonly view: EditorView) {}

    update(update: ViewUpdate): void {
      if (!update.view.hasFocus) {
        this.reset();
        return;
      }
      if (!update.docChanged && !update.selectionSet) return;
      if (this.timer === undefined) this.view.scrollDOM.classList.add('steady-caret');
      else window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.reset(), 550);
    }

    private reset(): void {
      if (this.timer === undefined) return;
      window.clearTimeout(this.timer);
      this.timer = undefined;
      this.view.scrollDOM.classList.remove('steady-caret');
    }

    destroy(): void {
      this.reset();
    }
  },
);
