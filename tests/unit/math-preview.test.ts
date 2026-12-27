import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { renderDecisions } from '../../src/renderer/editor/live-preview/decisions';
import {
  livePreview,
  previewState,
  setPreviewComposing,
  reconcilePreview,
  setSourceMode,
} from '../../src/renderer/editor/live-preview/runtime';
import { mathState, setMathEngine, setMathNumbering } from '../../src/renderer/editor/math-state';
function stateFor(doc: string) {
  return EditorState.create({
    doc,
    selection: { anchor: doc.length },
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      createMarkdownSupport(),
      livePreview(),
    ],
  });
}
describe('source based math presentation', () => {
  it('emits opaque exact inline math and focuses the whole expression', () => {
    const source = '甲😀 $a_1 * b &amp;$ end',
      state = stateFor(source),
      widgets = state.field(previewState).decisions.inlineWidgets;
    expect(widgets).toHaveLength(1);
    expect(widgets[0]).toMatchObject({
      from: 4,
      to: source.indexOf('$ end') + 1,
      kind: 'math',
      text: 'a_1 * b &amp;',
    });
    expect(
      state.update({ selection: { anchor: 6 } }).state.field(previewState).decisions.inlineWidgets,
    ).toEqual([]);
  });
  it.each([
    '$$\nx^2\n$$\n\nend',
    '> $$\n> x^2\n> $$\n\nend',
    '- before\n\n  $$\n  x^2\n  $$\n\nend',
    '[^n]: before\n\n    $$\n    x^2\n    $$\n\nend',
  ])('keeps display math separate from its structural container %s', (source) => {
    const state = stateFor(source),
      decisions = state.field(previewState).decisions,
      math = decisions.blockWidgets.filter((block) => block.kind === 'math');
    expect(math).toHaveLength(1);
    expect(math[0]!.math?.tex.trim()).toBe('x^2');
    for (const block of decisions.blockWidgets.filter((block) => block.kind !== 'math'))
      expect(block.from < math[0]!.to && block.to > math[0]!.from).toBe(false);
    const focused = state.update({ selection: { anchor: source.indexOf('x^2') } }).state;
    expect(
      focused.field(previewState).decisions.blockWidgets.filter((block) => block.kind === 'math'),
    ).toEqual([]);
  });
  it('projects formula runs inside tables and headings', () => {
    const state = stateFor('# $a+b$\n\n| H |\n| - |\n| $a\\|b$ |\n\nend'),
      blocks = state.field(previewState).decisions.blockWidgets;
    expect(blocks[0]!.lines[0]!.runs.some((run) => run.math === 'a+b')).toBe(true);
    expect(blocks[1]!.table!.rows[1]!.cells[0]!.runs.some((run) => run.math === 'a|b')).toBe(true);
  });
  it('changes engine and numbering without changing document, index or preview identities', () => {
    const state = stateFor('$$x$$\n\nend'),
      next = state.update({
        effects: [setMathEngine.of('mathjax'), setMathNumbering.of(true)],
      }).state;
    expect(next.doc).toBe(state.doc);
    expect(next.field(mathState).index).toBe(state.field(mathState).index);
    expect(next.field(previewState).decorations).toBe(state.field(previewState).decorations);
    expect(next.field(mathState)).toMatchObject({ engine: 'mathjax', numbering: true });
  });
  it('freezes math decisions during composition and reconciles without another key', () => {
    let state = stateFor('$$x$$\n\nend');
    const original = state.field(previewState).decisions.blockWidgets;
    state = state.update({
      effects: setPreviewComposing.of(true),
      changes: { from: 2, to: 3, insert: 'y' },
    }).state;
    expect(state.field(previewState).decisions.blockWidgets[0]!.key).toBe(original[0]!.key);
    state = state.update({
      effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)],
    }).state;
    expect(state.field(previewState).decisions.blockWidgets[0]!.math?.tex).toBe('y');
    expect(
      state.update({ effects: setSourceMode.of(true) }).state.field(previewState).decisions
        .blockWidgets,
    ).toEqual([]);
  });
  it('matches fresh decisions through 600 seeded edits and reverse selections', () => {
    let state = stateFor(
        '$x$\n\n> $$\n> y\n> $$\n\n- $a$\n\n  $$b$$\n\n| H |\n| - |\n| $x$ |\n\nend',
      ),
      seed = 0x44ace;
    const parser = createMarkdownSupport().language.parser;
    for (let i = 0; i < 600; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const from = seed % (state.doc.length + 1),
        to = Math.min(state.doc.length, from + ((seed >>> 8) % 3));
      state = state.update({
        changes: { from, to, insert: ['$', '\n', ' ', '>', '*', '\\', '|', '😀'][i % 8]! },
      }).state;
      if (i % 4 === 0)
        state = state.update({
          selection: EditorSelection.single(
            Math.min(from, state.doc.length),
            Math.min(to, state.doc.length),
          ),
        }).state;
      const preview = state.field(previewState);
      expect(preview.decisions, `prefix ${i}`).toEqual(
        renderDecisions(state.doc, preview.tree, state.selection, {
          sourceMode: false,
          parsedTo: preview.parsedTo,
        }),
      );
      expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
      state = state.update({}).state;
      expect(state.field(previewState).decisions, `complete ${i}`).toEqual(
        renderDecisions(state.doc, parser.parse(state.doc.toString()), state.selection, {
          sourceMode: false,
        }),
      );
    }
  });
});
