import { Compartment, EditorState, type Extension, type Range } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { previewState } from './live-preview/runtime';
import { spelling } from './spelling';

export const modeNames = {
  readOnly: '只读模式',
  focus: '专注模式',
  typewriter: '打字机模式',
  spelling: '拼写检查',
  toolbar: '工具栏',
  statusbar: '状态栏',
};
export type Mode = keyof typeof modeNames;
export type Modes = Record<Mode, boolean>;
export function loadModes(): Modes {
  const modes: Modes = {
    readOnly: false,
    focus: false,
    typewriter: false,
    spelling: false,
    toolbar: true,
    statusbar: true,
  };
  try {
    for (const key of ['focus', 'typewriter', 'toolbar', 'statusbar', 'spelling'] as const) {
      const value = localStorage.getItem('typilex.' + key);
      if (value === 'true' || value === 'false') modes[key] = value === 'true';
    }
  } catch {
    /* Profile unavailable. */
  }
  return modes;
}
const active = Decoration.line({ class: 'writing-active' });
function focusedLines(view: EditorView) {
  const { doc, selection } = view.state;
  const rows: Range<Decoration>[] = [];
  const tree = syntaxTree(view.state);
  const ranges = selection.ranges.map(({ from, to }) => {
    let node = tree.resolveInner(from, from === doc.lineAt(from).from ? 1 : -1);
    while (node.parent && node.name !== 'Paragraph') node = node.parent;
    return node.name === 'Paragraph'
      ? { from: node.from, to: Math.max(to, node.to) }
      : { from, to };
  });
  for (let pos = view.viewport.from; pos <= view.viewport.to;) {
    const line = doc.lineAt(pos);
    if (ranges.some((r) => line.to >= r.from && line.from <= r.to))
      rows.push(active.range(line.from));
    pos = line.to + 1;
  }
  return Decoration.set(rows);
}
const focusMode = ViewPlugin.fromClass(
  class {
    decorations;
    constructor(view: EditorView) {
      this.decorations = focusedLines(view);
    }
    update(u: ViewUpdate) {
      if (
        u.docChanged ||
        u.selectionSet ||
        u.viewportChanged ||
        syntaxTree(u.startState) !== syntaxTree(u.state)
      )
        this.decorations = focusedLines(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);

const typewriter = ViewPlugin.fromClass(
  class {
    constructor(view: EditorView) {
      this.center(view);
    }
    update(u: ViewUpdate) {
      if (
        u.selectionSet ||
        u.docChanged ||
        u.heightChanged ||
        u.startState.field(previewState).composing !== u.state.field(previewState).composing
      )
        this.center(u.view);
    }
    center(view: EditorView) {
      view.requestMeasure({
        key: this,
        read: (v) => {
          if (
            v.plugin(typewriter) !== this ||
            v.composing ||
            v.compositionStarted ||
            v.state.field(previewState).composing
          )
            return 0;
          const caret = v.coordsAtPos(v.state.selection.main.head);
          const box = v.scrollDOM.getBoundingClientRect();
          return caret ? (caret.top + caret.bottom - box.top - box.bottom) / 2 : 0;
        },
        write: (delta, v) => {
          if (Math.abs(delta) > 1) v.scrollDOM.scrollTop += delta;
        },
      });
    }
  },
);
export const writingModes = new Compartment();
export function modeExtensions(modes: Modes): Extension {
  const extensions: Extension[] = [];
  if (modes.readOnly)
    extensions.push(
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.contentAttributes.of({ tabindex: '0', 'aria-readonly': 'true' }),
    );
  if (modes.focus) extensions.push(focusMode);
  if (modes.spelling) extensions.push(spelling);
  if (modes.typewriter) extensions.push(typewriter);
  return extensions;
}
