import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import {
  renderDecisions,
  selectionPresentationUnchanged,
} from '../../src/renderer/editor/live-preview/decisions';
import {
  livePreview,
  previewState,
  setSourceMode,
  setPreviewComposing,
  reconcilePreview,
} from '../../src/renderer/editor/live-preview/runtime';
import { footnoteState } from '../../src/renderer/editor/footnote-state';
import {
  footnoteHistory,
  footnoteJumpTransaction,
  footnoteReturnTransaction,
} from '../../src/renderer/editor/footnote-navigation';

const parser = createMarkdownSupport().language.parser;
function stateFor(source: string, anchor = source.length) {
  return EditorState.create({
    doc: source,
    selection: { anchor },
    extensions: [createMarkdownSupport(), livePreview()],
  });
}
function fresh(state: EditorState) {
  return renderDecisions(state.doc, parser.parse(state.doc.sliceString(0)), state.selection, {
    sourceMode: state.field(previewState).sourceMode,
  });
}

describe('footnote decisions and source navigation', () => {
  it('replaces only defined reference ranges and hides definition markers without changing source', () => {
    const source = '甲😀[^n] [^missing]\n\n[^n]: **body**\n\n    second\n\nend';
    const state = stateFor(source),
      decisions = state.field(previewState).decisions;
    expect(decisions.inlineWidgets).toEqual([
      {
        from: 3,
        to: 7,
        kind: 'footnote',
        text: '1',
        label: 'n',
        sourceLabel: 'n',
        key: JSON.stringify(['footnote', '[^n]', '1', 'n', 'n']),
      },
    ]);
    const definition = decisions.blockWidgets.find((widget) => widget.kind === 'footnote')!;
    expect(definition.footnote).toEqual({
      label: 'n',
      sourceLabel: 'n',
      number: 1,
      references: 1,
      header: true,
    });
    expect(definition.lines.map((line) => line.runs.map((run) => run.text).join(''))).toEqual([
      'body',
      '',
      'second',
    ]);
    expect(definition.lines[0]!.runs[0]!.styles).toContain('strong');
    expect(state.doc.sliceString(0)).toBe(source);
  });
  it.each([3, 4, 5, 7])('reveals reference source at delimiter/content position %i', (position) => {
    const source = 'A  [^n] Z\n\n[^n]: body\n\nend';
    const state = stateFor(source),
      tree = parser.parse(source),
      selection = EditorSelection.single(position);
    const decisions = renderDecisions(state.doc, tree, selection, { sourceMode: false });
    expect(decisions.inlineWidgets).toEqual([]);
    expect(
      selectionPresentationUnchanged(state.doc, tree, state.selection, selection, {
        sourceMode: false,
      }),
    ).toBe(false);
  });
  it('reveals the complete definition and its nested table even when simple blocks retain preview', () => {
    const source = 'use[^n]\n\n[^n]: body\n\n    | A |\n    | - |\n    | B |\n\n    tail\n\nend';
    const state = stateFor(source),
      tree = parser.parse(source);
    const decisions = renderDecisions(
      state.doc,
      tree,
      EditorSelection.single(source.indexOf('body') + 1),
      { sourceMode: false, revealFocusedBlocks: false },
    );
    expect(decisions.blockWidgets).toEqual([]);
    expect(decisions.inlineWidgets).toHaveLength(1);
  });
  it('keeps code and table spans separate from definition widgets with no overlapping replacements', () => {
    const source =
      'use[^n]\n\n[^n]: first\n\n    ```js\n    x\n    ```\n\n    | A |\n    | - |\n    | [^n] |\n\n    tail\n\nend';
    const state = stateFor(source),
      widgets = state.field(previewState).decisions.blockWidgets;
    expect(widgets.filter((widget) => widget.kind === 'footnote')).toHaveLength(2);
    expect(widgets.filter((widget) => widget.kind === 'table')).toHaveLength(1);
    for (let i = 1; i < widgets.length; i++)
      expect(widgets[i]!.from).toBeGreaterThan(widgets[i - 1]!.to);
    expect(widgets.some((widget) => source.slice(widget.from, widget.to).includes('```'))).toBe(
      false,
    );
  });
  it('renders numbering as atomic source runs inside headings, lists and tables', () => {
    const source = '# H[^n]\n\n- L[^n]\n\n| A |\n| - |\n| T[^n] |\n\n[^n]: note\n\nend';
    const decisions = stateFor(source).field(previewState).decisions;
    const references = decisions.blockWidgets
      .flatMap((widget) => [
        ...widget.lines.flatMap((line) => line.runs),
        ...(widget.table?.rows.flatMap((row) => row.cells.flatMap((cell) => cell.runs)) ?? []),
      ])
      .filter((run) => run.footnote !== undefined);
    expect(references).toHaveLength(3);
    for (const run of references)
      expect(run).toMatchObject({ text: '1', footnote: 'n', atomic: true });
  });
  it('refreshes unchanged table and definition keys after renumbering', () => {
    const source = '| A |\n| - |\n| [^a] |\n\n[^a]: A\n\n[^b]: B\n\nend';
    let state = stateFor(source);
    const table = state
      .field(previewState)
      .decisions.blockWidgets.find((widget) => widget.kind === 'table')!;
    state = state.update({ changes: { from: 0, insert: '[^b]\n\n' } }).state;
    expect(state.field(previewState).decisions).toEqual(fresh(state));
    const next = state
      .field(previewState)
      .decisions.blockWidgets.find((widget) => widget.kind === 'table')!;
    expect(next.key).not.toBe(table.key);
    expect(next.table!.rows[1]!.cells[0]!.runs.find((run) => run.footnote)?.text).toBe('2');
  });
  it('freezes existing note numbers during composition and reconciles all affected notes at commit', () => {
    const source = 'use[^a]\n\n[^a]: A\n\n[^b]: B\n\nend';
    let state = stateFor(source).update({ effects: setPreviewComposing.of(true) }).state;
    state = state.update({ changes: { from: 0, insert: '[^b] ' } }).state;
    expect(state.field(previewState).decisions.inlineWidgets.map((widget) => widget.text)).toEqual([
      '1',
    ]);
    state = state.update({
      effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)],
    }).state;
    expect(state.field(previewState).decisions).toEqual(fresh(state));
    expect(state.field(previewState).decisions.inlineWidgets.map((widget) => widget.text)).toEqual([
      '1',
      '2',
    ]);
  });
  it('jumps and returns to the precise second occurrence without document/history edits', () => {
    const source = 'first[^n] second[^n]\n\n[^n]: body\n\nend';
    let state = stateFor(source);
    const position = source.indexOf('[^n]', 10) + 2,
      doc = state.doc;
    state = state.update(footnoteJumpTransaction(state, position)!).state;
    expect(state.selection.main.head).toBe(source.indexOf('[^n]:'));
    expect(state.field(footnoteHistory)).toHaveLength(1);
    expect(
      state.field(previewState).decisions.blockWidgets.some((widget) => widget.kind === 'footnote'),
    ).toBe(false);
    state = state.update(footnoteReturnTransaction(state, 'n')!).state;
    expect(state.selection.main.head).toBe(position);
    expect(state.field(footnoteHistory)).toEqual([]);
    expect(state.doc).toBe(doc);
  });
  it('maps bookmarks through preceding edits and rejects removed/renamed source references', () => {
    const source = 'first[^n]\n\n[^n]: body\n\nend';
    let state = stateFor(source);
    state = state.update(footnoteJumpTransaction(state, 7)!).state;
    state = state.update({ changes: { from: 0, insert: 'prefix ' } }).state;
    expect(state.update(footnoteReturnTransaction(state)!).state.selection.main.head).toBe(14);
    state = state.update({ changes: { from: 12, to: 16, insert: 'gone' } }).state;
    expect(footnoteReturnTransaction(state)).toBeUndefined();
  });
  it('allows explicit occurrence returns and remains valid in source mode', () => {
    const source = 'first[^n] second[^n]\n\n[^n]: body\n\nend';
    let state = stateFor(source);
    state = state.update({ effects: setSourceMode.of(true) }).state;
    const specification = footnoteReturnTransaction(state, 'n', 1)!;
    state = state.update(specification).state;
    expect(state.selection.main.head).toBe(source.indexOf('[^n]', 10) + 2);
    expect(state.field(previewState).decisions.blockWidgets).toEqual([]);
    expect(state.field(footnoteState).index.note('n')?.references).toHaveLength(2);
  });
  it('matches a complete decision oracle through 500 seeded note boundary edits', () => {
    let state = stateFor('use[^a] and[^b]\n\n[^a]: A **bold**[^b]\n\n    second\n\n[^b]: B\n\nend');
    let random = 129;
    for (let i = 0; i < 500; i++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const from = random % (state.doc.length + 1);
      state = state.update({
        changes: {
          from,
          to: Math.min(state.doc.length, from + (i % 3 === 0 ? 1 : 0)),
          insert: ['[', ']', '^', ':', '\n', ' ', 'a', '>', '`', '😀'][i % 10]!,
        },
      }).state;
      const current = state.field(previewState);
      expect(current.decisions, `parsed note presentation edit ${i}`).toEqual(
        renderDecisions(state.doc, current.tree, state.selection, {
          sourceMode: current.sourceMode,
          parsedTo: current.parsedTo,
        }),
      );
      expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
      state = state.update({}).state;
      expect(state.field(previewState).decisions, `complete note presentation edit ${i}`).toEqual(
        fresh(state),
      );
    }
  });
});
