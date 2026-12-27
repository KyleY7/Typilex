import {
  Decoration,
  ViewPlugin,
  type EditorView,
  type ViewUpdate,
  type DecorationSet,
} from '@codemirror/view';
import { StateEffect, type Range } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { isolateHistory } from '@codemirror/commands';
import { previewState } from './live-preview/runtime';

const refreshed = StateEffect.define<DecorationSet>();
const errorMark = Decoration.mark({ class: 'spelling-error' });
const composing = (view: EditorView) =>
  view.composing || view.compositionStarted || view.state.field(previewState).composing;
function* words(view: EditorView) {
  const { doc } = view.state;
  const tree = syntaxTree(view.state);
  for (const { from, to } of view.visibleRanges) {
    for (const match of doc
      .sliceString(from, to)
      .matchAll(/\p{Script=Latin}+(?:['’-]\p{Script=Latin}+)*/gu)) {
      const word = match[0];
      if (word.length < 2 || word.length > 64) continue;
      const start = from + match.index;
      let node = tree.resolveInner(start, 1);
      while (
        node.parent &&
        !/^(FencedCode|CodeBlock|InlineCode|URL|HTMLTag|BlockMath|InlineMath|Frontmatter)$/.test(
          node.name,
        )
      )
        node = node.parent;
      if (!node.parent) yield { word, from: start, to: start + word.length };
    }
  }
}
export const spelling = ViewPlugin.fromClass(
  class {
    decorations = Decoration.none;
    timer?: number;
    destroyed = false;
    generation = 0;
    constructor(readonly view: EditorView) {
      this.schedule();
    }
    update(u: ViewUpdate) {
      for (const t of u.transactions)
        for (const effect of t.effects) if (effect.is(refreshed)) this.decorations = effect.value;
      if (
        u.docChanged ||
        u.viewportChanged ||
        u.startState.field(previewState).composing !== u.state.field(previewState).composing
      ) {
        if (u.docChanged) this.decorations = Decoration.none;
        this.schedule();
      }
    }
    schedule() {
      const generation = ++this.generation;
      window.clearTimeout(this.timer);
      const view = this.view;
      let attempts = 0;
      const checks = words(view);
      const ranges: Range<Decoration>[] = [];
      const run = async () => {
        if (this.destroyed) return;
        if (composing(view)) {
          this.timer = window.setTimeout(run, 300);
          return;
        }
        const ready = await window.desktop.spellWords([]);
        if (this.destroyed || generation !== this.generation) return;
        if (!ready) {
          view.dom.dataset.spelling = 'unavailable';
          if (++attempts < 5) this.timer = window.setTimeout(run, 500);
          return;
        }
        view.dom.dataset.spelling = 'ready';
        const batch: { word: string; from: number; to: number }[] = [];
        while (batch.length < 96) {
          const next = checks.next();
          if (next.done) break;
          batch.push(next.value);
        }
        const errors = await window.desktop.spellWords(batch.map((w) => w.word));
        if (this.destroyed || generation !== this.generation) return;
        if (!errors) {
          view.dom.dataset.spelling = 'unavailable';
          return;
        }
        batch.forEach(({ from, to }, i) => {
          if (errors?.[i]) ranges.push(errorMark.range(from, to));
        });
        if (batch.length === 96) this.timer = window.setTimeout(run, 10);
        else view.dispatch({ effects: refreshed.of(Decoration.set(ranges, true)) });
      };
      this.timer = window.setTimeout(run, 300);
    }
    destroy() {
      this.destroyed = true;
      window.clearTimeout(this.timer);
      delete this.view.dom.dataset.spelling;
    }
  },
  {
    decorations: (p) => p.decorations,
    eventHandlers: {
      contextmenu(event, view) {
        if (
          composing(view) ||
          !(event.target instanceof Element) ||
          !event.target.closest('.spelling-error')
        )
          return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null) return false;
        const mark = this.decorations.iter(pos);
        if (!mark.value || mark.from > pos) return false;
        const { from, to } = mark,
          doc = view.state.doc,
          word = doc.sliceString(from, to);
        event.preventDefault();
        void window.desktop.spellingMenu(word, !view.state.readOnly).then((result) => {
          if (this.destroyed || view.state.doc !== doc || !result.ok || !result.value) return;
          if (result.value.added) {
            this.schedule();
            return;
          }
          if (result.value.added === false) {
            view.dom.dataset.spelling = 'failed';
            return;
          }
          if (result.value.replacement && !view.state.readOnly && !composing(view)) {
            view.dispatch({
              changes: { from, to, insert: result.value.replacement },
              annotations: isolateHistory.of('full'),
              userEvent: 'input.spelling',
            });
            view.focus();
          }
        });
        return true;
      },
    },
  },
);
