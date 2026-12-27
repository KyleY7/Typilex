import { describe, expect, it } from 'vitest';
import { EditorState, EditorSelection } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import {
  livePreview,
  previewState,
  setPreviewComposing,
  reconcilePreview,
  setSourceMode,
} from '../../src/renderer/editor/live-preview/runtime';
import { diagramState, setDiagramsEnabled } from '../../src/renderer/editor/diagram-state';
import { renderDecisions } from '../../src/renderer/editor/live-preview/decisions';
function stateFor(doc: string) {
  let state = EditorState.create({
    doc,
    selection: { anchor: doc.length },
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      createMarkdownSupport(),
      livePreview(),
    ],
  });
  expect(ensureSyntaxTree(state, doc.length, 1000)).not.toBeNull();
  state = state.update({}).state;
  return state;
}
describe('Mermaid preview decisions and source focus', () => {
  it.each([
    '```mermaid\nflowchart TD\nA-->B\n```\n\nend',
    '> ```mermaid\n> flowchart TD\n> A-->B\n> ```\n\nend',
    '- before\n\n  ```mermaid\n  flowchart TD\n  A-->B\n  ```\n\nend',
    '[^n]: before\n\n    ```mermaid\n    flowchart TD\n    A-->B\n    ```\n\nend',
  ])('uses an independent diagram unit without overlapping its parent: %s', (source) => {
    const state = stateFor(source),
      blocks = state.field(previewState).decisions.blockWidgets,
      diagrams = blocks.filter((block) => block.kind === 'diagram');
    expect(diagrams).toHaveLength(1);
    expect(diagrams[0]!.diagram!.code).toBe('flowchart TD\nA-->B');
    for (const block of blocks.filter((block) => block.kind !== 'diagram'))
      expect(block.from < diagrams[0]!.to && block.to > diagrams[0]!.from).toBe(false);
    const focused = state.update({ selection: { anchor: source.indexOf('A-->B') } }).state;
    expect(
      focused
        .field(previewState)
        .decisions.blockWidgets.filter((block) => block.kind === 'diagram'),
    ).toEqual([]);
  });
  it('keeps alert context while its fenced diagram is independently previewed', () => {
    const state = stateFor('> [!NOTE]\n>\n> ```mermaid\n> flowchart TD\n> A-->B\n> ```\n\nend');
    expect(
      state.field(previewState).decisions.blockWidgets.find((block) => block.diagram)?.callout,
    ).toEqual({ type: 'NOTE', header: false });
  });
  it('always reveals a focused diagram even when ordinary focused blocks can remain previewed', () => {
    const source = '```mermaid\nflowchart TD\nA-->B\n```\n\nend',
      state = stateFor(source);
    expect(
      renderDecisions(
        state.doc,
        createMarkdownSupport().language.parser.parse(source),
        EditorSelection.single(18),
        { sourceMode: false, revealFocusedBlocks: false },
      ).blockWidgets,
    ).toEqual([]);
  });
  it('disabling diagrams and source mode expose exact fences and do not reuse another preference cache', () => {
    let state = stateFor('```mermaid\nflowchart TD\nA-->B\n```\n\n' + 'body '.repeat(1000));
    const original = state.doc;
    state = state.update({ effects: setDiagramsEnabled.of(false) }).state;
    expect(state.doc).toBe(original);
    expect(state.field(previewState).decisions.blockWidgets).toEqual([]);
    state = state.update({ changes: { from: state.doc.length, insert: 'x' } }).state;
    state = state.update({ changes: { from: state.doc.length - 1, to: state.doc.length } }).state;
    state = state.update({ effects: setDiagramsEnabled.of(true) }).state;
    expect(
      state.field(previewState).decisions.blockWidgets.filter((block) => block.diagram),
    ).toHaveLength(1);
    state = state.update({ effects: setSourceMode.of(true) }).state;
    expect(state.field(previewState).decisions.blockWidgets).toEqual([]);
  });
  it('freezes diagram DOM decisions through composition and reconciles the new source without another key', () => {
    let state = stateFor('```mermaid\nflowchart TD\nA-->B\n```\n\nend');
    const old = state.field(previewState).decisions.blockWidgets[0]!;
    state = state.update({
      effects: setPreviewComposing.of(true),
      changes: { from: state.doc.toString().indexOf('A-->B'), insert: 'C-->D\n' },
    }).state;
    expect(state.field(previewState).decisions.blockWidgets[0]!.key).toBe(old.key);
    state = state.update({
      effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)],
    }).state;
    expect(state.field(previewState).decisions.blockWidgets[0]!.diagram!.code).toContain('C-->D');
  });
  it('does not widgetize unfinished, empty or ordinary code fences', () => {
    for (const source of ['```mermaid\nA-->B', '```mermaid\n\n```', '```js\nA-->B\n```'])
      expect(stateFor(source).field(previewState).decisions.blockWidgets).toEqual([]);
  });
  it('matches parsed-prefix and completed presentation after 700 seeded fence/container edits', () => {
    let state = stateFor(
        '```mermaid\nflowchart TD\nA-->B\n```\n\n> - ```mermaid\n>   pie\n>   "中文" : 4\n>   ```\n\nend',
      ),
      seed = 0xc2ade;
    const parser = createMarkdownSupport().language.parser;
    for (let i = 0; i < 700; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const from = seed % (state.doc.length + 1),
        to = Math.min(state.doc.length, from + ((seed >>> 8) % 3));
      state = state.update({
        changes: { from, to, insert: ['`', '~', '\n', ' ', '>', 'mermaid', '😀', 'A-->B'][i % 8]! },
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
      expect(state.field(diagramState).documentIdentity).toBeDefined();
    }
  });
});
