import { describe, expect, it, vi } from 'vitest';
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import { history, redo, undo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree, language, syntaxTree } from '@codemirror/language';
import type { MarkdownParser } from '@lezer/markdown';
import { Direction, keymap, EditorView, type ViewUpdate } from '@codemirror/view';
import { renderDecisions } from '../../src/renderer/editor/live-preview/decisions';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { completeParseCacheStats } from '../../src/renderer/editor/complete-parse-cache';
import {
  livePreview,
  inlineDecorationsForView,
  previewState,
  PreviewView,
  reconcilePreview,
  setPreviewComposing,
  setSourceMode,
} from '../../src/renderer/editor/live-preview/runtime';
import { setLayoutAnchor } from '../../src/renderer/editor/layout-anchor';

function editor(text: string, selection = EditorSelection.cursor(text.length), production = false) {
  let state = EditorState.create({
    doc: text,
    selection,
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      production ? createMarkdownSupport() : markdown({ base: markdownLanguage }),
      history(),
      livePreview(),
    ],
  });
  return {
    get state() {
      return state;
    },
    dispatch(transaction: Transaction | TransactionSpec) {
      state =
        transaction instanceof Transaction ? transaction.state : state.update(transaction).state;
    },
  };
}

function assertEquivalent(state: EditorState): void {
  const current = state.field(previewState);
  const expected = renderDecisions(state.doc, syntaxTree(state), state.selection, {
    sourceMode: current.sourceMode,
    parsedTo: current.parsedTo,
    revealFocusedBlocks: true,
  });
  expect(current.decisions).toEqual(expected);
  const actualDecorations: string[] = [];
  const iterator = current.decorations.iter();
  while (iterator.value) {
    expect(iterator.from).toBeGreaterThanOrEqual(0);
    expect(iterator.to).toBeGreaterThan(iterator.from);
    expect(iterator.to).toBeLessThanOrEqual(state.doc.length);
    actualDecorations.push(
      `${iterator.from}:${iterator.to}:${iterator.value.spec.widget ? 'block' : (iterator.value.spec.class ?? 'hidden')}`,
    );
    iterator.next();
  }
  expect(actualDecorations.sort()).toEqual(
    [
      ...expected.blockWidgets.map((range) => `${range.from}:${range.to}:block`),
      ...expected.hiddenRanges.map((range) => `${range.from}:${range.to}:hidden`),
      ...expected.styleMarks.map((range) => `${range.from}:${range.to}:cm-md-${range.style}`),
    ].sort(),
  );
  const direct: string[] = [];
  for (const cursor = current.layoutDecorations.iter(); cursor.value; cursor.next())
    direct.push(`${cursor.from}:${cursor.to}:${cursor.value.spec.widget ? 'block' : 'hidden'}`);
  expect(direct.sort()).toEqual(
    [
      ...expected.blockWidgets.map((range) => `${range.from}:${range.to}:block`),
      ...expected.hiddenRanges
        .filter((range) => state.doc.sliceString(range.from, range.to).includes('\n'))
        .map((range) => `${range.from}:${range.to}:hidden`),
    ].sort(),
  );
  const expectedHeadingLines = new Map<number, string>();
  if (!current.sourceMode)
    syntaxTree(state).iterate({
      enter(node) {
        if (!/^(?:ATX|Setext)Heading[1-6]$/.test(node.name) || node.to > current.parsedTo) return;
        for (
          let number = state.doc.lineAt(node.from).number;
          number <= state.doc.lineAt(node.to - 1).number;
          number++
        )
          expectedHeadingLines.set(
            state.doc.line(number).from,
            `cm-md-source-heading-${node.name.at(-1)}`,
          );
      },
    });
  const actualHeadingLines: string[] = [];
  for (const cursor = current.sourceHeadingDecorations.iter(); cursor.value; cursor.next()) {
    expect(cursor.to).toBe(cursor.from);
    actualHeadingLines.push(`${cursor.from}:${cursor.value.spec.class as string}`);
  }
  expect(actualHeadingLines.sort()).toEqual(
    [...expectedHeadingLines].map(([from, name]) => `${from}:${name}`).sort(),
  );
}

function completeTree(target: ReturnType<typeof editor>): void {
  expect(ensureSyntaxTree(target.state, target.state.doc.length, 1000)).not.toBeNull();
  target.dispatch({});
}

describe('stable selection presentation reuse', () => {
  it('keeps immutable preview state for navigation in a large plain paragraph', () => {
    const target = editor(
      'bench seed ' + 'plain text '.repeat(9100),
      EditorSelection.cursor(8),
      true,
    );
    completeTree(target);
    const previous = target.state.field(previewState);
    target.dispatch({ selection: EditorSelection.cursor(7, -1), userEvent: 'select' });
    expect(target.state.selection.main.head).toBe(7);
    expect(target.state.field(previewState)).toBe(previous);
    assertEquivalent(target.state);
  });

  it('recomputes when an inline or structural focus changes and excludes composition', () => {
    const source = '# heading\n\nplain **bold *nested* end** tail';
    const target = editor(source, EditorSelection.cursor(source.indexOf('plain')));
    for (const position of [source.indexOf('bold'), source.indexOf('nested'), source.length, 2]) {
      target.dispatch({ selection: EditorSelection.cursor(position), userEvent: 'select' });
      assertEquivalent(target.state);
    }
    const previous = target.state.field(previewState);
    target.dispatch({
      effects: setPreviewComposing.of(true),
      selection: EditorSelection.cursor(3),
    });
    expect(target.state.field(previewState)).not.toBe(previous);
    expect(target.state.field(previewState).composing).toBe(true);
    target.dispatch({ effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)] });
    assertEquivalent(target.state);
  });
});

describe('CM6 live preview state', () => {
  it('keeps a complete-parse hit safe through canceled composition and pending mode toggles', () => {
    const text = '# 标题\n\n' + '段落 **粗体** 与正文。\n\n'.repeat(400);
    const target = editor(text, EditorSelection.cursor(4), true);
    completeTree(target);
    const parser = target.state.facet(language)!.parser as MarkdownParser;
    expect(completeParseCacheStats(parser)?.entries).toBe(1);
    target.dispatch({ effects: setPreviewComposing.of(true) });
    target.dispatch({ changes: { from: 4, insert: 'zhong' }, selection: { anchor: 9 } });
    target.dispatch({ effects: setSourceMode.of(true) });
    target.dispatch({ effects: setSourceMode.of(false) });
    expect(target.state.field(previewState).composing).toBe(true);
    expect(target.state.field(previewState).sourceMode).toBe(false);
    target.dispatch({ changes: { from: 4, to: 9 }, selection: { anchor: 4 } });
    target.dispatch({ effects: setPreviewComposing.of(false) });
    completeTree(target);
    expect(target.state.doc.toString()).toBe(text);
    expect(completeParseCacheStats(parser)!.hits).toBeGreaterThanOrEqual(1);
    expect(target.state.field(previewState).composing).toBe(false);
    expect(target.state.field(previewState).sourceMode).toBe(false);
    assertEquivalent(target.state);
  });

  it('reuses an exact complete presentation after fence editing and retains current source/tree', () => {
    const text = '```js\n' + 'plain **bold** value.\n'.repeat(250) + '\n```\n\nend';
    const target = editor(text, EditorSelection.cursor(3), true);
    completeTree(target);
    target.dispatch({ changes: { from: 2, to: 3 }, selection: { anchor: 2 } });
    completeTree(target);
    const broken = target.state.field(previewState);
    expect(broken.parsedTo).toBe(target.state.doc.length);
    expect(broken.presentationCache).toHaveLength(2);
    assertEquivalent(target.state);
    target.dispatch({ changes: { from: 2, insert: '`' }, selection: { anchor: 3 } });
    completeTree(target);
    expect(target.state.field(previewState).presentationCache).toHaveLength(2);
    target.dispatch({ selection: { anchor: 2 } });
    target.dispatch({ selection: { anchor: 3 } });
    target.dispatch({ changes: { from: 2, to: 3 }, selection: { anchor: 2 } });
    completeTree(target);
    const reused = target.state.field(previewState);
    expect(reused.index).toBe(broken.index);
    expect(reused.decorations).toBe(broken.decorations);
    expect(reused.tree).toBe(syntaxTree(target.state));
    expect(target.state.doc.toString()).toBe('``js\n' + text.slice(6));
    assertEquivalent(target.state);
    target.dispatch({ effects: setPreviewComposing.of(true) });
    expect(target.state.field(previewState).presentationCache).toEqual([]);
    target.dispatch({ effects: setPreviewComposing.of(false) });
    expect(target.state.field(previewState).presentationCache).toEqual([]);
    target.dispatch({ effects: setSourceMode.of(true) });
    expect(target.state.field(previewState).presentationCache).toEqual([]);
  });

  it('does not reuse different selections and bounds continuously unique presentation entries', () => {
    const text = '**bold** ' + 'plain text '.repeat(400);
    const target = editor(text, EditorSelection.cursor(2), true);
    completeTree(target);
    for (let step = 0; step < 12; step++) {
      target.dispatch({ changes: { from: 9, to: 10, insert: String.fromCharCode(97 + step) } });
      completeTree(target);
      const current = target.state.field(previewState);
      expect(current.presentationCache.length).toBeLessThanOrEqual(2);
      expect(
        current.presentationCache.reduce((sum, entry) => sum + entry.doc.length, 0),
      ).toBeLessThanOrEqual(1_048_576);
      assertEquivalent(target.state);
    }
    const source = target.state.doc.toString();
    const focused = target.state.field(previewState);
    target.dispatch({
      changes: { from: 9, insert: 'X' },
      selection: { anchor: target.state.doc.length + 1 },
    });
    completeTree(target);
    target.dispatch({
      changes: { from: 9, to: 10 },
      selection: { anchor: target.state.doc.length - 1 },
    });
    completeTree(target);
    expect(target.state.doc.toString()).toBe(source);
    expect(target.state.field(previewState).index).not.toBe(focused.index);
    expect(target.state.field(previewState).decisions.styleMarks).toContainEqual({
      from: 2,
      to: 6,
      style: 'strong',
    });
    assertEquivalent(target.state);
  });

  it('bypasses presentation caching for parsers without the factory fixed-grammar identity', () => {
    const target = editor('plain text '.repeat(500));
    target.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(target.state.field(previewState).presentationCache).toEqual([]);
    assertEquivalent(target.state);
  });

  it('projects ordinary inline ranges into each visible region while retaining full semantics', () => {
    const target = editor('**one**\n\n**two**\n\n# heading\n\nend');
    const records = (ranges: ReturnType<typeof inlineDecorationsForView>) => {
      const output: string[] = [];
      for (const cursor = ranges.iter(); cursor.value; cursor.next())
        output.push(`${cursor.from}:${cursor.to}:${cursor.value.spec.class ?? 'hidden'}`);
      return output.sort();
    };
    expect(
      records(
        inlineDecorationsForView(target.state, [
          { from: 0, to: 7 },
          { from: 0, to: 7 },
        ]),
      ),
    ).toEqual(['0:2:hidden', '2:5:cm-md-strong', '5:7:hidden']);
    expect(records(inlineDecorationsForView(target.state, [{ from: 9, to: 16 }]))).toEqual([
      '11:14:cm-md-strong',
      '14:16:hidden',
      '9:11:hidden',
    ]);
    expect(target.state.field(previewState).layoutDecorations.size).toBe(1);
    assertEquivalent(target.state);
    target.dispatch({ selection: EditorSelection.cursor(3) });
    expect(inlineDecorationsForView(target.state, [{ from: 0, to: 7 }]).size).toBe(0);
    expect(inlineDecorationsForView(target.state, [{ from: 9, to: 16 }]).size).toBe(3);
    assertEquivalent(target.state);
    target.dispatch({ effects: setSourceMode.of(true) });
    expect(target.state.field(previewState).layoutDecorations.size).toBe(0);
    expect(
      inlineDecorationsForView(target.state, [{ from: 0, to: target.state.doc.length }]).size,
    ).toBe(0);
  });

  it('keeps a multi-line link replacement in the direct layout collection', () => {
    const source = '[name](https://example.com\n "title")\n\nend';
    const target = editor(source);
    const direct = target.state.field(previewState).layoutDecorations.iter();
    expect(direct.from).toBe(5);
    expect(direct.to).toBe(source.indexOf(')') + 1);
    expect(target.state.field(previewState).layoutDecorations.size).toBe(1);
    const visible = inlineDecorationsForView(target.state, [{ from: 0, to: source.indexOf('\n') }]);
    expect(visible.size).toBe(2);
    for (const cursor = visible.iter(); cursor.value; cursor.next())
      if (!cursor.value.spec.class)
        expect(source.slice(cursor.from, cursor.to)).not.toContain('\n');
    assertEquivalent(target.state);
  });

  it('retains every distinct range when immutable inline values are shared', () => {
    const target = editor('**one** and **two**\n\nend');
    const complete = target.state.field(previewState).decorations;
    const values: Array<{ from: number; to: number; value: unknown }> = [];
    for (const cursor = complete.iter(); cursor.value; cursor.next())
      values.push({ from: cursor.from, to: cursor.to, value: cursor.value });
    expect(values).toHaveLength(6);
    expect(values[0].value).toBe(values[2].value);
    expect(values[1].value).toBe(values[4].value);
    const projected = inlineDecorationsForView(target.state, [
      { from: 0, to: 18 },
      { from: 0, to: target.state.doc.length },
    ]);
    expect(projected.size).toBe(6);
    target.dispatch({ effects: setPreviewComposing.of(true) });
    target.dispatch({
      changes: [
        { from: 1, insert: '\n' },
        { from: 13, insert: '\n' },
      ],
    });
    expect(target.state.field(previewState).layoutDecorations.size).toBe(2);
    target.dispatch({ effects: setPreviewComposing.of(false) });
    assertEquivalent(target.state);
  });

  it('keeps frozen hidden ranges legal when a composing transaction inserts a newline', () => {
    const target = editor('**bold**\n\nend');
    target.dispatch({ effects: setPreviewComposing.of(true) });
    target.dispatch({ changes: { from: 1, insert: '\n' } });
    const direct = target.state.field(previewState).layoutDecorations.iter();
    expect(direct.from).toBe(0);
    expect(direct.to).toBe(3);
    const projected = inlineDecorationsForView(target.state, [
      { from: 0, to: target.state.doc.length },
    ]);
    for (const cursor = projected.iter(); cursor.value; cursor.next())
      if (!cursor.value.spec.class)
        expect(target.state.doc.sliceString(cursor.from, cursor.to)).not.toContain('\n');
    target.dispatch({ effects: setPreviewComposing.of(false) });
    assertEquivalent(target.state);
  });

  it('does not project a frozen direct replacement twice after its newline is removed', () => {
    const source = '[name](https://example.com\n "title")\n\nend';
    const target = editor(source);
    target.dispatch({ effects: setPreviewComposing.of(true) });
    target.dispatch({ changes: { from: source.indexOf('\n'), to: source.indexOf('\n') + 1 } });
    const preview = target.state.field(previewState);
    expect(preview.layoutDecorations.size).toBe(1);
    expect(
      inlineDecorationsForView(target.state, [{ from: 0, to: target.state.doc.length }]).size,
    ).toBe(2);
    target.dispatch({ effects: setPreviewComposing.of(false) });
    assertEquivalent(target.state);
  });

  it('provides block and inline decorations without a view or viewport', () => {
    const target = editor('# Title\n\n**bold** and *italic* and `code` and ~~old~~\n\nend');
    const preview = target.state.field(previewState);
    expect(preview.parsedTo).toBe(target.state.doc.length);
    expect(preview.decisions.blockWidgets.map((item) => item.kind)).toEqual(['heading']);
    expect(preview.decisions.styleMarks.map((item) => item.style)).toEqual([
      'strong',
      'emphasis',
      'code',
      'strike',
    ]);
    expect(preview.decorations.size).toBeGreaterThan(4);
    assertEquivalent(target.state);
  });

  it('leaves source visible without a parser', () => {
    const state = EditorState.create({ doc: '# Unknown\n\n**source**', extensions: livePreview() });
    const preview = state.field(previewState);
    expect(preview.parsedTo).toBe(0);
    expect(preview.decorations.size).toBe(0);
    expect(preview.decisions).toEqual({
      hiddenRanges: [],
      styleMarks: [],
      blockWidgets: [],
      inlineWidgets: [],
    });
  });

  it('updates both old and new focus units, including all selection ranges', () => {
    const target = editor('# First\n\n# Second\n\n**third**\n\nend');
    target.dispatch({
      selection: EditorSelection.create([EditorSelection.cursor(3), EditorSelection.range(22, 20)]),
    });
    expect(target.state.selection.ranges[1].anchor).toBe(22);
    expect(target.state.selection.ranges[1].head).toBe(20);
    expect(
      target.state.field(previewState).decisions.blockWidgets.map((item) => item.from),
    ).toEqual([9]);
    assertEquivalent(target.state);
    target.dispatch({ selection: EditorSelection.cursor(13) });
    assertEquivalent(target.state);
    expect(
      target.state.field(previewState).decisions.blockWidgets.map((item) => item.from),
    ).toEqual([0]);
  });

  it('preserves text, reverse selections and undo history across source-mode toggles', () => {
    const target = editor('# Original\n\n**content**\n\nend');
    target.dispatch({ changes: { from: 4, insert: 'new ' }, userEvent: 'input.type' });
    target.dispatch({ selection: EditorSelection.range(21, 16) });
    const source = target.state.doc;
    const selection = target.state.selection;
    target.dispatch({ effects: setSourceMode.of(true) });
    expect(target.state.doc).toBe(source);
    expect(target.state.selection.eq(selection)).toBe(true);
    expect(target.state.field(previewState).decorations.size).toBe(0);
    target.dispatch({ effects: setSourceMode.of(false) });
    expect(target.state.doc).toBe(source);
    expect(target.state.selection.eq(selection)).toBe(true);
    assertEquivalent(target.state);
    expect(undo(target)).toBe(true);
    expect(target.state.doc.toString()).toBe('# Original\n\n**content**\n\nend');
    expect(redo(target)).toBe(true);
    expect(target.state.doc.eq(source)).toBe(true);
    assertEquivalent(target.state);
  });

  it('maps source ranges and preserves an unaffected block widget instance after a preceding edit', () => {
    const target = editor('intro\n\n# Stable **title**\n\nend');
    const before = target.state.field(previewState);
    const widgets: unknown[] = [];
    before.decorations.between(7, 25, (_from, _to, value) => {
      if (value.spec.widget) widgets.push(value.spec.widget);
    });
    target.dispatch({ changes: { from: 2, insert: '中😀' } });
    const after = target.state.field(previewState);
    expect(after.decisions.blockWidgets[0].from).toBe(before.decisions.blockWidgets[0].from + 3);
    expect(after.decisions.blockWidgets[0].lines[0].runs[0].from).toBe(
      before.decisions.blockWidgets[0].lines[0].runs[0].from + 3,
    );
    const afterWidgets: unknown[] = [];
    after.decorations.between(10, 28, (_from, _to, value) => {
      if (value.spec.widget) afterWidgets.push(value.spec.widget);
    });
    expect(afterWidgets).toEqual(widgets);
    expect(afterWidgets[0]).toBe(widgets[0]);
    assertEquivalent(target.state);
  });

  it('maps frozen decorations during composition and reconciles without text changes', () => {
    const target = editor('**中文**\n\n# Unchanged\n\nend', EditorSelection.cursor(3));
    const before = target.state.field(previewState).decisions.blockWidgets[0];
    target.dispatch({ effects: setPreviewComposing.of(true) });
    target.dispatch({ changes: { from: 0, insert: '前方\n' } });
    target.dispatch({ changes: { from: 6, insert: '拼' } });
    const frozen = target.state.field(previewState);
    expect(frozen.composing).toBe(true);
    expect(frozen.decisions.blockWidgets[0].from).toBe(before.from + 4);
    expect(frozen.decisions.hiddenRanges).toEqual([]);
    const source = target.state.doc;
    target.dispatch({
      effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)],
    });
    expect(target.state.doc).toBe(source);
    expect(target.state.field(previewState).composing).toBe(false);
    assertEquivalent(target.state);
  });

  it('defers repeated source mode toggles and applies only the last request after composition', () => {
    const target = editor('# Title\n\nend');
    const decorations = target.state.field(previewState).decorations;
    target.dispatch({ effects: setPreviewComposing.of(true) });
    target.dispatch({ effects: setSourceMode.of(true) });
    expect(target.state.field(previewState).composing).toBe(true);
    expect(target.state.field(previewState).sourceMode).toBe(false);
    expect(target.state.field(previewState).pendingSourceMode).toBe(true);
    expect(target.state.field(previewState).decorations).toBe(decorations);
    target.dispatch({ effects: setSourceMode.of(false) });
    expect(target.state.field(previewState).pendingSourceMode).toBe(false);
    expect(target.state.field(previewState).decorations).toBe(decorations);
    target.dispatch({ effects: setSourceMode.of(true) });
    expect(target.state.field(previewState).sourceMode).toBe(false);
    expect(target.state.field(previewState).pendingSourceMode).toBe(true);
    target.dispatch({ effects: setPreviewComposing.of(false) });
    assertEquivalent(target.state);
    expect(target.state.field(previewState).sourceMode).toBe(true);
    expect(target.state.field(previewState).pendingSourceMode).toBeUndefined();
    expect(target.state.field(previewState).decorations.size).toBe(0);
  });

  it('keeps an applied source mode visible until the requested preview can safely resume', () => {
    const target = editor('# Title\n\nend');
    target.dispatch({ effects: setSourceMode.of(true) });
    target.dispatch({ effects: setPreviewComposing.of(true) });
    target.dispatch({ effects: setSourceMode.of(false) });
    const frozen = target.state.field(previewState);
    expect(frozen.sourceMode).toBe(true);
    expect(frozen.pendingSourceMode).toBe(false);
    expect(frozen.decorations.size).toBe(0);
    target.dispatch({ effects: setPreviewComposing.of(false) });
    assertEquivalent(target.state);
    expect(target.state.field(previewState).sourceMode).toBe(false);
    expect(target.state.field(previewState).decorations.size).toBe(1);
  });

  it('uses pending toggle parity without changing an applied mode during composition', () => {
    const target = editor('# Title\n\nend');
    target.dispatch({ effects: setPreviewComposing.of(true) });
    const decorations = target.state.field(previewState).decorations;
    for (let iteration = 0; iteration < 4; iteration++) {
      const before = target.state.field(previewState);
      target.dispatch({
        effects: setSourceMode.of(!(before.pendingSourceMode ?? before.sourceMode)),
      });
      expect(target.state.field(previewState).sourceMode).toBe(false);
      expect(target.state.field(previewState).decorations).toBe(decorations);
    }
    expect(target.state.field(previewState).pendingSourceMode).toBe(false);
    target.dispatch({ effects: setPreviewComposing.of(false) });
    expect(target.state.field(previewState).sourceMode).toBe(false);
    expect(target.state.field(previewState).pendingSourceMode).toBeUndefined();
    expect(target.state.field(previewState).decorations).toBe(decorations);
    assertEquivalent(target.state);
  });

  it('maps nested widget source ranges safely through external changes during composition', () => {
    const target = editor('active\n\n> one\n> two\n\nend', EditorSelection.cursor(2));
    target.dispatch({ effects: setPreviewComposing.of(true) });
    target.dispatch({ changes: { from: 10, to: 19, insert: 'replacement' } });
    const frozen = target.state.field(previewState);
    for (const block of frozen.decisions.blockWidgets) {
      expect(block.from).toBeLessThanOrEqual(block.to);
      for (const line of block.lines) {
        expect(line.from).toBeLessThanOrEqual(line.to);
        for (const run of line.runs) {
          expect(run.from).toBeLessThanOrEqual(run.to);
          expect(run.to).toBeLessThanOrEqual(target.state.doc.length);
        }
      }
    }
    target.dispatch({ effects: setPreviewComposing.of(false) });
    assertEquivalent(target.state);
  });

  it('clears a frozen block replaced by newlines when composition ends', () => {
    const target = editor('active\n\n- |\n\nend', EditorSelection.cursor(2));
    target.dispatch({ effects: setPreviewComposing.of(true) });
    target.dispatch({ changes: { from: 8, to: 11, insert: '\n' } });
    expect(target.state.field(previewState).composing).toBe(true);
    expect(target.state.doc.toString()).toBe('active\n\n\n\n\nend');
    target.dispatch({ effects: setPreviewComposing.of(false) });
    const result = target.state.field(previewState);
    expect(result.decisions).toEqual({
      hiddenRanges: [],
      styleMarks: [],
      blockWidgets: [],
      inlineWidgets: [],
    });
    expect(result.decorations.size).toBe(0);
    expect(result.pending).toEqual([]);
    assertEquivalent(target.state);
  });

  it('maps inclusive frozen block boundaries consistently and removes fully deleted widgets', () => {
    const target = editor('active\n\n# H\n\nend', EditorSelection.cursor(2));
    target.dispatch({ effects: setPreviewComposing.of(true) });
    target.dispatch({ changes: { from: 8, insert: 'X' } });
    const frozen = target.state.field(previewState);
    expect(frozen.decisions.blockWidgets.map(({ from, to }) => ({ from, to }))).toEqual([
      { from: 8, to: 12 },
    ]);
    expect(frozen.decorations.iter().from).toBe(8);
    expect(frozen.decorations.iter().to).toBe(12);
    target.dispatch({ changes: { from: 0, to: target.state.doc.length } });
    const empty = target.state.field(previewState);
    expect(empty.decorations.size).toBe(0);
    expect(empty.layoutDecorations.size).toBe(0);
    expect(empty.decisions.blockWidgets).toEqual([]);
    target.dispatch({ effects: setPreviewComposing.of(false) });
    assertEquivalent(target.state);
  });

  it('freezes focused heading typography when composition replaces its complete syntax', () => {
    const target = editor('active\n\n# Heading\n\nend', EditorSelection.range(8, 17));
    const record = () => {
      const result: Array<{ from: number; to: number; class: string }> = [];
      for (
        const cursor = target.state.field(previewState).sourceHeadingDecorations.iter();
        cursor.value;
        cursor.next()
      )
        result.push({ from: cursor.from, to: cursor.to, class: cursor.value.spec.class as string });
      return result;
    };
    expect(record()).toEqual([{ from: 8, to: 8, class: 'cm-md-source-heading-1' }]);
    target.dispatch({ effects: setPreviewComposing.of(true) });
    target.dispatch({ changes: { from: 8, to: 17, insert: 'a' } });
    expect(record()).toEqual([{ from: 8, to: 8, class: 'cm-md-source-heading-1' }]);
    target.dispatch({ effects: setPreviewComposing.of(false) });
    expect(record()).toEqual([]);
    assertEquivalent(target.state);
  });

  it.each([
    ['remove a code fence', '```\n# Hidden\n**code**\n```\n\n# After\n\nend', 0, 3, ''],
    ['insert a code fence', '# Visible\n\n**bold**\n\n# After\n\nend', 0, 0, '```\n'],
    ['change nested list indentation', '- parent\n  - child\n- sibling\n\nend', 9, 11, ''],
    ['join two paragraphs', '**first**\n\n*second*\n\nend', 9, 11, ' '],
    ['remove a heading marker', '# Title\n\n**bold**\n\nend', 0, 2, ''],
    ['turn a paragraph into a Setext heading', 'Title\ntext\n\nend', 6, 10, '===='],
    ['remove a quote boundary', '> first\n> second\n\nend', 8, 10, ''],
    ['delete all source', '# title\n\n**bold**\n\nend', 0, 23, ''],
  ] as const)('%s matches the full pure decision result', (_name, text, from, to, insert) => {
    const target = editor(text);
    target.dispatch({ changes: { from, to: Math.min(to, text.length), insert } });
    assertEquivalent(target.state);
  });

  it.each([1, 22])(
    'reconciles a fence invalidated by its preceding newline (initial cursor %s)',
    (position) => {
      const text = 'a\n```\n> q\n```\n# H\n\nend';
      const target = editor(text, EditorSelection.cursor(Math.min(position, text.length)));
      target.dispatch({
        changes: { from: 1, to: 2, insert: '' },
        selection: EditorSelection.cursor(0),
      });
      // The old opening fence is now literal paragraph text. Its former quote
      // becomes a real block, and its old closing fence starts code through EOF.
      // Expected offsets are authored against the resulting source, not derived
      // from the incremental range expansion or the full decision function.
      expect(target.state.doc.toString()).toBe('a```\n> q\n```\n# H\n\nend');
      const result = target.state.field(previewState).decisions;
      expect(result.hiddenRanges).toEqual([]);
      expect(result.styleMarks).toEqual([]);
      expect(result.blockWidgets.map(({ from, to, kind }) => ({ from, to, kind }))).toEqual([
        { from: 5, to: 8, kind: 'quote' },
      ]);
      expect(result.blockWidgets[0].lines[0].runs).toEqual([
        { from: 7, to: 8, text: 'q', styles: [] },
      ]);
      assertEquivalent(target.state);
    },
  );

  it('matches full decisions through 4000 seeded mixed-structure boundary edits', () => {
    const lines = [
      '# H',
      '**b** and *e*',
      '> q',
      '>',
      '- a',
      '  - b',
      '3. c',
      '---',
      '===',
      '```',
      '```js',
      '  code',
      '[a](https://x.test)',
      '<span>x</span>',
      '| a | b |',
      '| - | - |',
      '',
      'plain',
    ];
    const insertions = [
      'x',
      '\n',
      '**',
      '# ',
      '> ',
      '- ',
      '`',
      '😀',
      '',
      '  ',
      '---',
      '===',
      '[',
      ']',
      '(',
      ')',
    ];
    let seed = 83723;
    const random = (maximum: number): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % maximum;
    };
    for (let example = 0; example < 40; example++) {
      const text = `${Array.from({ length: 12 }, () => lines[random(lines.length)]).join('\n')}\n\nend`;
      const target = editor(text);
      for (let step = 0; step < 100; step++) {
        const from = random(target.state.doc.length + 1);
        const to = Math.min(target.state.doc.length, from + random(10));
        const insert = insertions[random(insertions.length)]!;
        const nextLength = target.state.doc.length - (to - from) + insert.length;
        target.dispatch({
          changes: { from, to, insert },
          selection: EditorSelection.cursor(
            Math.min(nextLength, random(target.state.doc.length + 1)),
          ),
        });
        assertEquivalent(target.state);
      }
    }
  });

  it('retains the old focused unit when an edit seed ends at that cursor position', () => {
    const target = editor('a**\n# H\n\nend', EditorSelection.cursor(4));
    expect(target.state.field(previewState).decisions.blockWidgets).toEqual([]);
    target.dispatch({
      changes: { from: 1, to: 3, insert: '[' },
      selection: EditorSelection.cursor(0),
    });
    expect(target.state.doc.toString()).toBe('a[\n# H\n\nend');
    expect(
      target.state.field(previewState).decisions.blockWidgets.map(({ from, to, kind }) => ({
        from,
        to,
        kind,
      })),
    ).toEqual([{ from: 3, to: 6, kind: 'heading' }]);
    assertEquivalent(target.state);
  });

  it('propagates alternating fence dependencies through both old and new structural units', () => {
    const target = editor(
      'a\n```\n> q\n```\nplain\n```\n**b**\n```\n# H\n\nend',
      EditorSelection.cursor(1),
    );
    target.dispatch({
      changes: { from: 1, to: 2, insert: '' },
      selection: EditorSelection.cursor(0),
    });
    const result = target.state.field(previewState).decisions;
    expect(result.blockWidgets.map(({ from, to, kind }) => ({ from, to, kind }))).toEqual([
      { from: 5, to: 8, kind: 'quote' },
    ]);
    expect(result.hiddenRanges).toEqual([
      { from: 23, to: 25, kind: 'strong' },
      { from: 26, to: 28, kind: 'strong' },
    ]);
    expect(result.styleMarks).toEqual([{ from: 25, to: 26, style: 'strong' }]);
    assertEquivalent(target.state);
  });

  it('matches full decisions through deterministic edits, focus changes and undo', () => {
    const target = editor(
      '# Heading\n\n**strong** with [a link](https://example.com)\n\n- one\n- two\n\n> quote\n\nend',
    );
    let seed = 29;
    const random = (maximum: number): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % maximum;
    };
    const insertions = ['x', '\n', '**', '# ', '> ', '- ', '`', '中😀', '', ' '];
    for (let step = 0; step < 90; step++) {
      const from = random(target.state.doc.length + 1);
      const to = Math.min(target.state.doc.length, from + random(4));
      target.dispatch({
        changes: { from, to, insert: insertions[random(insertions.length)] },
        userEvent: 'input.type',
      });
      assertEquivalent(target.state);
      target.dispatch({ selection: EditorSelection.cursor(random(target.state.doc.length + 1)) });
      assertEquivalent(target.state);
      if (step % 11 === 0 && undo(target)) assertEquivalent(target.state);
    }
  });

  it('handles a later parser tree without requiring a document edit', () => {
    const text =
      Array.from({ length: 4000 }, (_, index) => `# Heading ${index}\n\n`).join('') + 'end';
    const target = editor(text);
    const before = target.state.field(previewState);
    const complete = ensureSyntaxTree(target.state, target.state.doc.length, 500);
    expect(complete).not.toBeNull();
    target.dispatch({});
    const after = target.state.field(previewState);
    expect(after.parsedTo).toBe(text.length);
    expect(after.decisions.blockWidgets).toHaveLength(4000);
    expect(target.state.doc.toString()).toBe(text);
    if (before.parsedTo < text.length)
      expect(after.decorations.size).toBeGreaterThan(before.decorations.size);
    assertEquivalent(target.state);
  });

  it('does not serialize the full document during an ordinary input transaction', () => {
    const target = editor('**first**\n\n# Stable\n\nend');
    const spy = vi.spyOn(target.state.doc, 'toString').mockImplementation(() => {
      throw new Error('Full document serialization on input');
    });
    try {
      target.dispatch({ changes: { from: 3, insert: 'x' } });
    } finally {
      spy.mockRestore();
    }
    assertEquivalent(target.state);
  });
});

function adapterView(target: ReturnType<typeof editor>) {
  const measures = new Map<unknown, () => () => void>();
  let compositionStarted = false;
  let visiblePosition = 0;
  let viewportStart = 0;
  let positionTop: (position: number) => number = () => 100;
  const scroll = Object.assign(new EventTarget(), {
    scrollTop: 100,
    clientTop: 0,
    clientLeft: 0,
    clientHeight: 400,
    getBoundingClientRect: () => ({ top: 0, left: 0, bottom: 400, right: 600 }),
  });
  const dispatch = vi.fn((transaction: Transaction | TransactionSpec) =>
    target.dispatch(transaction),
  );
  const coordinates = vi.fn((position: number) => ({
    top: positionTop(position) - scroll.scrollTop,
    bottom: positionTop(position) - scroll.scrollTop + 20,
    left: 0,
    right: 10,
  }));
  const view = {
    get state() {
      return target.state;
    },
    get composing() {
      return compositionStarted;
    },
    get compositionStarted() {
      return compositionStarted;
    },
    get documentTop() {
      return -scroll.scrollTop;
    },
    get viewport() {
      return { from: viewportStart, to: target.state.doc.length };
    },
    scaleY: 1,
    dispatch,
    scrollDOM: scroll,
    contentDOM: { getBoundingClientRect: () => ({ left: 0, top: -scroll.scrollTop }) },
    posAtCoords: () => visiblePosition,
    coordsAtPos: coordinates,
    lineBlockAtHeight: () => ({ from: 0, top: 0 }),
    lineBlockAt: () => ({ from: 0, top: 0 }),
    textDirectionAt: () => Direction.LTR,
    requestMeasure(request?: NonNullable<Parameters<EditorView['requestMeasure']>[0]>) {
      if (!request) return;
      measures.set(request.key ?? request, () => {
        const result = request.read(view as unknown as EditorView);
        return () => request.write?.(result, view as unknown as EditorView);
      });
    },
  };
  return {
    view: view as unknown as EditorView,
    dispatch,
    coordinates,
    scroll,
    setViewportStart(position: number) {
      viewportStart = position;
    },
    setComposing(value: boolean) {
      compositionStarted = value;
    },
    setGeometry(position: number, top: (position: number) => number) {
      visiblePosition = position;
      positionTop = top;
    },
    flushMeasurements() {
      let cycles = 0;
      while (measures.size) {
        if (cycles++ > 5) throw new Error('Measurement loop did not settle');
        const requests = [...measures.values()];
        measures.clear();
        const writes = requests.map((read) => read());
        for (const write of writes) write();
      }
      return cycles;
    },
    update(adapter: PreviewView, transaction: Transaction) {
      target.dispatch(transaction);
      adapter.update({
        view: this.view,
        startState: transaction.startState,
        state: transaction.state,
        changes: transaction.changes,
        docChanged: transaction.docChanged,
        selectionSet: !!transaction.selection,
        geometryChanged: true,
        transactions: [transaction],
      } as unknown as ViewUpdate);
    },
  };
}

describe('live preview public view adapter', () => {
  it('defers glyph lookup until the visible block is in the rendered viewport', () => {
    const mock = adapterView(editor('first\nsecond'));
    mock.setViewportStart(6);
    const lookup = vi.spyOn(mock.view, 'posAtCoords');
    const adapter = new PreviewView(mock.view);
    try {
      mock.flushMeasurements();
      expect(lookup).not.toHaveBeenCalled();
      mock.setViewportStart(0);
      adapter.layoutScroll();
      mock.flushMeasurements();
      expect(lookup).toHaveBeenCalled();
    } finally {
      adapter.destroy();
    }
  });

  for (const phase of ['before-measure', 'after-measure'] as const)
    it(`cancels pending glyph materialization when composition starts ${phase}`, () => {
      vi.useFakeTimers();
      const target = editor('x'.repeat(100)),
        mock = adapterView(target);
      mock.setGeometry(5, () => 100);
      const adapter = new PreviewView(mock.view);
      const scroll = vi.spyOn(EditorView, 'scrollIntoView');
      try {
        mock.flushMeasurements();
        mock.coordinates.mockImplementation(() => null as never);
        // No explicit control target: an ordinary geometry correction is pending.
        mock.update(adapter, target.state.update({ effects: setSourceMode.of(true) }));
        if (phase === 'after-measure') mock.flushMeasurements();
        mock.setComposing(true);
        adapter.compositionStart();
        mock.flushMeasurements();
        vi.runOnlyPendingTimers();
        expect(scroll).not.toHaveBeenCalled();
      } finally {
        adapter.destroy();
        scroll.mockRestore();
        vi.useRealTimers();
      }
    });

  it('materializes an unavailable wrapped glyph through public scrolling before correcting its offset', () => {
    vi.useFakeTimers();
    const target = editor('x'.repeat(100)),
      mock = adapterView(target);
    mock.setGeometry(5, () => 100);
    const adapter = new PreviewView(mock.view);
    const original = EditorView.scrollIntoView;
    let materialized = false;
    const scroll = vi
      .spyOn(EditorView, 'scrollIntoView')
      .mockImplementation((position, options) => {
        materialized = true;
        return original(position, options);
      });
    try {
      mock.flushMeasurements();
      const before = { doc: target.state.doc, selection: target.state.selection };
      mock.coordinates.mockImplementation((position) =>
        materialized
          ? {
              top: 5000 - mock.scroll.scrollTop,
              bottom: 5020 - mock.scroll.scrollTop,
              left: position,
              right: position + 10,
            }
          : (null as never),
      );
      mock.update(
        adapter,
        target.state.update({
          effects: setLayoutAnchor.of({
            doc: target.state.doc,
            position: 5,
            kind: 'text',
            offset: -9,
            scrollTop: 100,
          }),
        }),
      );
      mock.flushMeasurements();
      expect(scroll).not.toHaveBeenCalled();
      vi.runOnlyPendingTimers();
      mock.flushMeasurements();
      vi.runOnlyPendingTimers();
      mock.flushMeasurements();
      expect(scroll).toHaveBeenCalledWith(5, { y: 'start', yMargin: 0 });
      expect(5000 - mock.scroll.scrollTop).toBe(-9);
      expect(target.state.doc).toBe(before.doc);
      expect(target.state.selection.eq(before.selection)).toBe(true);
    } finally {
      adapter.destroy();
      scroll.mockRestore();
      vi.useRealTimers();
    }
  });

  it('retains the same mode glyph through modifier and mode keys, then recaptures after navigation or another layout action', () => {
    const target = editor('x'.repeat(100)),
      mock = adapterView(target);
    mock.setGeometry(5, () => 100);
    const adapter = new PreviewView(mock.view);
    const key = (key: string, ctrlKey = false) =>
      mock.scroll.dispatchEvent(Object.assign(new Event('keydown'), { key, ctrlKey }));
    try {
      const original = adapter.captureModeAnchor();
      expect(original[0]!.value.position).toBe(5);
      mock.update(adapter, target.state.update({ effects: [...original, setSourceMode.of(true)] }));
      mock.setGeometry(20, () => 140);
      for (const modifier of ['Control', 'Meta', 'Shift', 'Alt']) key(modifier);
      key('/', true);
      expect(adapter.captureModeAnchor()).toEqual(original);
      mock.update(
        adapter,
        target.state.update({ effects: [...original, setSourceMode.of(false)] }),
      );
      expect(adapter.captureModeAnchor()[0]!.value.position).toBe(5);
      key('ArrowDown');
      expect(adapter.captureModeAnchor()[0]!.value.position).toBe(20);
      mock.update(
        adapter,
        target.state.update({
          effects: setLayoutAnchor.of({
            doc: target.state.doc,
            position: 30,
            kind: 'text',
            offset: 7,
            scrollTop: mock.scroll.scrollTop,
          }),
        }),
      );
      mock.setGeometry(40, () => 180);
      expect(adapter.captureModeAnchor()[0]!.value.position).toBe(40);
    } finally {
      adapter.destroy();
    }
  });

  for (const action of ['edit', 'selection', 'wheel', 'composition'] as const)
    it(`ends the mode glyph session after ${action}`, () => {
      const target = editor('x'.repeat(100)),
        mock = adapterView(target);
      mock.setGeometry(5, () => 100);
      const adapter = new PreviewView(mock.view);
      try {
        expect(adapter.captureModeAnchor()[0]!.value.position).toBe(5);
        mock.setGeometry(20, () => 140);
        if (action === 'edit')
          mock.update(adapter, target.state.update({ changes: { from: 3, insert: 'y' } }));
        else if (action === 'selection')
          mock.update(adapter, target.state.update({ selection: EditorSelection.cursor(10) }));
        else if (action === 'wheel') mock.scroll.dispatchEvent(new Event('wheel'));
        else adapter.compositionStart();
        const refreshed = adapter.captureModeAnchor();
        expect(refreshed[0]!.value.position).toBe(20);
        expect(refreshed[0]!.value.doc).toBe(target.state.doc);
      } finally {
        adapter.destroy();
      }
    });

  it('lets a queued correction settle across intermediate geometry and retains a new target from the same key event', () => {
    vi.useFakeTimers();
    const target = editor('x'.repeat(100)),
      mock = adapterView(target);
    mock.setGeometry(5, () => 100);
    const adapter = new PreviewView(mock.view);
    const settle = () => {
      mock.flushMeasurements();
      vi.runOnlyPendingTimers();
      mock.flushMeasurements();
    };
    const setTarget = (position: number) =>
      mock.update(
        adapter,
        target.state.update({
          effects: setLayoutAnchor.of({
            doc: target.state.doc,
            position,
            kind: 'text',
            offset: 0,
            scrollTop: mock.scroll.scrollTop,
          }),
        }),
      );
    try {
      settle();
      const measure = vi.spyOn(mock.view, 'requestMeasure');
      setTarget(5);
      for (let index = 0; index < 8; index++)
        adapter.update({
          view: mock.view,
          startState: target.state,
          state: target.state,
          geometryChanged: true,
          transactions: [],
        } as unknown as ViewUpdate);
      expect(measure).toHaveBeenCalledTimes(1);
      mock.setGeometry(5, () => 140);
      settle();
      expect(mock.scroll.scrollTop).toBe(140);
      // The capture listener releases the previous target before the keymap
      // creates a new one. It must not release that new target afterward.
      const keymap = () => setTarget(20);
      mock.scroll.addEventListener('keydown', keymap, { once: true });
      mock.scroll.dispatchEvent(new Event('keydown'));
      settle();
      mock.setGeometry(30, (position) => (position === 20 ? 180 : 190));
      adapter.layoutScroll();
      settle();
      expect(mock.scroll.scrollTop).toBe(180);
    } finally {
      adapter.destroy();
      vi.useRealTimers();
    }
  });
  it('keeps an explicit source glyph through later measurements and releases it on a real scroll event', () => {
    vi.useFakeTimers();
    const target = editor('x'.repeat(100)),
      mock = adapterView(target);
    mock.setGeometry(5, () => 100);
    const adapter = new PreviewView(mock.view);
    const settle = () => {
      mock.flushMeasurements();
      vi.runOnlyPendingTimers();
      mock.flushMeasurements();
    };
    try {
      settle();
      mock.update(
        adapter,
        target.state.update({
          effects: setLayoutAnchor.of({
            doc: target.state.doc,
            position: 5,
            kind: 'text',
            offset: 0,
            scrollTop: 100,
          }),
        }),
      );
      settle();
      mock.setGeometry(20, (position) => (position === 5 ? 140 : 130));
      mock.scroll.scrollTop = 110;
      adapter.layoutScroll();
      settle();
      expect(mock.scroll.scrollTop).toBe(140);
      mock.setGeometry(20, (position) => (position === 5 ? 170 : 160));
      mock.scroll.scrollTop = 150;
      adapter.layoutScroll();
      settle();
      expect(mock.scroll.scrollTop).toBe(170);
      mock.scroll.dispatchEvent(new Event('wheel'));
      mock.scroll.scrollTop = 200;
      settle();
      adapter.layoutScroll();
      settle();
      expect(mock.scroll.scrollTop).toBe(200);
      adapter.destroy();
      settle();
      mock.scroll.dispatchEvent(new Event('wheel'));
      expect(mock.flushMeasurements()).toBe(0);
    } finally {
      adapter.destroy();
      vi.useRealTimers();
    }
  });
  it('ignores a layout anchor captured from a different source document', () => {
    const target = editor('x'.repeat(100)),
      mock = adapterView(target),
      foreign = editor('foreign');
    mock.setGeometry(0, (position) => (position === 0 ? 100 : 200));
    const adapter = new PreviewView(mock.view);
    try {
      mock.flushMeasurements();
      mock.update(
        adapter,
        target.state.update({
          effects: setLayoutAnchor.of({
            doc: foreign.state.doc,
            position: 5,
            kind: 'text',
            offset: 0,
            scrollTop: 100,
          }),
        }),
      );
      mock.flushMeasurements();
      expect(mock.scroll.scrollTop).toBe(100);
    } finally {
      adapter.destroy();
    }
  });
  it('reconciles when native composing flags clear after the initial frame retries', () => {
    vi.useFakeTimers();
    const target = editor('# heading\n\nend');
    const mock = adapterView(target);
    const adapter = new PreviewView(mock.view);
    try {
      adapter.compositionStart();
      mock.setComposing(true);
      adapter.compositionEnd();
      vi.advanceTimersByTime(600);
      expect(target.state.field(previewState).composing).toBe(true);
      expect(mock.dispatch).toHaveBeenCalledTimes(1);
      mock.setComposing(false);
      vi.advanceTimersByTime(300);
      expect(target.state.field(previewState).composing).toBe(false);
      expect(mock.dispatch).toHaveBeenCalledTimes(2);
      expect(target.state.doc.toString()).toBe('# heading\n\nend');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      adapter.destroy();
      vi.useRealTimers();
    }
  });

  it('cancels a pending end generation on restart and cancels all work on destroy', () => {
    vi.useFakeTimers();
    const target = editor('# heading\n\nend');
    const mock = adapterView(target);
    const adapter = new PreviewView(mock.view);
    try {
      adapter.compositionStart();
      mock.setComposing(true);
      adapter.compositionEnd();
      vi.advanceTimersByTime(600);
      adapter.compositionStart();
      mock.setComposing(false);
      vi.advanceTimersByTime(600);
      expect(target.state.field(previewState).composing).toBe(true);
      expect(mock.dispatch).toHaveBeenCalledTimes(1);
      adapter.compositionEnd();
      adapter.destroy();
      vi.advanceTimersByTime(600);
      expect(mock.dispatch).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(mock.flushMeasurements()).toBe(1);
    } finally {
      adapter.destroy();
      vi.useRealTimers();
    }
  });

  it('recovers a frozen document state attached to a new view without another input', () => {
    vi.useFakeTimers();
    const target = editor('# heading\n\nend');
    target.dispatch({ effects: setPreviewComposing.of(true) });
    target.dispatch({ effects: setSourceMode.of(true) });
    const mock = adapterView(target);
    const adapter = new PreviewView(mock.view);
    try {
      expect(mock.dispatch).not.toHaveBeenCalled();
      vi.advanceTimersByTime(0);
      expect(target.state.field(previewState).composing).toBe(false);
      expect(target.state.field(previewState).sourceMode).toBe(true);
      expect(target.state.field(previewState).pendingSourceMode).toBeUndefined();
      assertEquivalent(target.state);
    } finally {
      adapter.destroy();
      vi.useRealTimers();
    }
  });

  it.each([
    [false, true, false],
    [false, true, true],
    [true, false, false],
    [true, false, true],
  ])(
    'applies source mode %s → %s once after native end (end before final input: %s)',
    (initialMode, requestedMode, endFirst) => {
      vi.useFakeTimers();
      const target = editor('# heading\n\nend');
      target.dispatch({ effects: setSourceMode.of(initialMode) });
      const mock = adapterView(target);
      const adapter = new PreviewView(mock.view);
      try {
        adapter.compositionStart();
        mock.setComposing(true);
        const decorations = target.state.field(previewState).decorations;
        target.dispatch({ effects: setSourceMode.of(requestedMode) });
        expect(target.state.field(previewState).sourceMode).toBe(initialMode);
        expect(target.state.field(previewState).decorations).toBe(decorations);
        if (endFirst) {
          adapter.compositionEnd();
          mock.setComposing(false);
        }
        mock.update(
          adapter,
          target.state.update({ changes: { from: target.state.doc.length, insert: '中' } }),
        );
        if (!endFirst) {
          adapter.compositionEnd();
          mock.setComposing(false);
        }
        // update() itself never reenters EditorView.dispatch.
        expect(mock.dispatch).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(0);
        expect(mock.dispatch).toHaveBeenCalledTimes(2);
        expect(target.state.field(previewState).sourceMode).toBe(requestedMode);
        expect(target.state.field(previewState).pendingSourceMode).toBeUndefined();
        expect(target.state.field(previewState).composing).toBe(false);
        expect(target.state.doc.toString()).toBe('# heading\n\nend中');
        assertEquivalent(target.state);
      } finally {
        adapter.destroy();
        vi.useRealTimers();
      }
    },
  );

  it('keeps the measured visible source position through two pre-measure edits and wrapping changes', () => {
    const target = editor('x'.repeat(100));
    const mock = adapterView(target);
    mock.setGeometry(50, () => 100);
    const adapter = new PreviewView(mock.view);
    try {
      expect(mock.flushMeasurements()).toBe(1);
      mock.update(adapter, target.state.update({ changes: { from: 0, insert: 'abc' } }));
      mock.update(adapter, target.state.update({ changes: { from: 0, insert: 'de' } }));
      mock.setGeometry(55, (position) => (position === 55 ? 150 : 0));
      expect(mock.flushMeasurements()).toBeLessThanOrEqual(2);
      expect(mock.coordinates).toHaveBeenCalledWith(55, 1);
      expect(mock.scroll.scrollTop).toBe(150);
      expect(mock.dispatch).not.toHaveBeenCalled();
    } finally {
      adapter.destroy();
    }
  });

  it.each(['', '\n\n# H\n\nend'])(
    'retains the original text anchor through an internal height-map scroll (%s)',
    (suffix) => {
      vi.useFakeTimers();
      const target = editor('x'.repeat(100) + suffix);
      const mock = adapterView(target);
      mock.setGeometry(50, () => 100);
      const adapter = new PreviewView(mock.view);
      try {
        mock.flushMeasurements();
        mock.update(adapter, target.state.update({ effects: setSourceMode.of(true) }));
        mock.scroll.scrollTop = 600;
        mock.setGeometry(70, (position) => (position === 50 ? 180 : 600));
        adapter.layoutScroll();
        mock.flushMeasurements();
        expect(mock.scroll.scrollTop).toBe(180);
        vi.advanceTimersByTime(0);
        mock.flushMeasurements();
        expect(mock.scroll.scrollTop).toBe(180);
        expect(mock.coordinates).toHaveBeenCalledWith(50, 1);
        expect(mock.dispatch).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        adapter.destroy();
        vi.useRealTimers();
      }
    },
  );

  it('lets a user scroll cancel a queued layout correction', () => {
    const target = editor('# heading\n\nend');
    const mock = adapterView(target);
    mock.setGeometry(13, () => 100);
    const adapter = new PreviewView(mock.view);
    try {
      mock.flushMeasurements();
      mock.update(adapter, target.state.update({ effects: setSourceMode.of(true) }));
      mock.scroll.scrollTop = 170;
      mock.setGeometry(13, () => 200);
      adapter.userScroll();
      expect(mock.flushMeasurements()).toBe(1);
      expect(mock.scroll.scrollTop).toBe(170);
      expect(mock.dispatch).not.toHaveBeenCalled();
    } finally {
      adapter.destroy();
    }
  });

  it.each([
    ['Delete', 'אבג\n# heading\n\nend', 3, 4],
    ['Backspace', '# heading\nאבג\n\nend', 10, 9],
  ])(
    '%s enters the logical source neighbor without using visual character motion',
    (key, text, at, expected) => {
      const target = editor(text as string, EditorSelection.cursor(at as number));
      const mock = adapterView(target);
      const visualMotion = vi.fn(() => EditorSelection.cursor(0));
      Object.assign(mock.view, { textDirectionAt: () => Direction.RTL, moveByChar: visualMotion });
      const binding = target.state
        .facet(keymap)
        .flat()
        .find((item) => item.key === key);
      expect(binding?.run?.(mock.view)).toBe(true);
      expect(visualMotion).not.toHaveBeenCalled();
      expect(target.state.selection.main.head).toBe(expected);
      expect(target.state.doc.toString()).toBe(text);
      expect(target.state.field(previewState).decisions.blockWidgets).toEqual([]);
    },
  );

  it('uses CodeMirror text direction for horizontal arrow motion', () => {
    const target = editor('אבג\n# heading\n\nend', EditorSelection.cursor(3));
    const mock = adapterView(target);
    const visualMotion = vi.fn(() => EditorSelection.cursor(4));
    Object.assign(mock.view, { textDirectionAt: () => Direction.RTL, moveByChar: visualMotion });
    const before = target.state.selection.main;
    const binding = target.state
      .facet(keymap)
      .flat()
      .find((item) => item.key === 'ArrowRight');
    expect(binding?.run?.(mock.view)).toBe(true);
    expect(visualMotion).toHaveBeenCalledWith(before, false);
    expect(target.state.selection.main.head).toBe(4);
  });

  it.each([
    ['a **bold**\n\nend', 0],
    ['a <br> next\n\nend', 1],
    ['a &#10; next\n\nend', 1],
  ] as const)(
    'delegates inline-only horizontal navigation without computing visual motion twice: %s',
    (source, layoutSize) => {
      const target = editor(source, EditorSelection.cursor(0));
      expect(target.state.field(previewState).index.size).toBeGreaterThan(0);
      expect(target.state.field(previewState).layoutDecorations.size).toBe(layoutSize);
      const mock = adapterView(target);
      const move = vi.fn(() => EditorSelection.cursor(1));
      Object.assign(mock.view, { moveByChar: move });
      for (const key of ['ArrowLeft', 'ArrowRight']) {
        const binding = target.state
          .facet(keymap)
          .flat()
          .find((item) => item.key === key);
        expect(binding?.run?.(mock.view)).toBe(false);
      }
      expect(move).not.toHaveBeenCalled();
      expect(target.state.selection.main.head).toBe(0);
    },
  );

  it('avoids origin glyph queries and resumes exact anchoring after scrolling', () => {
    const target = editor('plain **text**\n\n' + 'body\n'.repeat(100));
    const mock = adapterView(target);
    mock.scroll.scrollTop = 0;
    const adapter = new PreviewView(mock.view);
    try {
      mock.flushMeasurements();
      expect(mock.coordinates).not.toHaveBeenCalled();
      mock.update(adapter, target.state.update({ effects: setSourceMode.of(true) }));
      mock.flushMeasurements();
      expect(mock.coordinates).not.toHaveBeenCalled();
      expect(mock.scroll.scrollTop).toBe(0);
      mock.scroll.scrollTop = 100;
      mock.setGeometry(50, () => 100);
      adapter.userScroll();
      mock.flushMeasurements();
      expect(mock.coordinates).toHaveBeenCalledWith(50, 1);
      mock.update(adapter, target.state.update({ effects: setSourceMode.of(false) }));
      mock.setGeometry(50, () => 150);
      mock.flushMeasurements();
      expect(mock.scroll.scrollTop).toBe(150);
      expect(target.state.doc.toString()).toBe('plain **text**\n\n' + 'body\n'.repeat(100));
    } finally {
      adapter.destroy();
    }
  });
});
