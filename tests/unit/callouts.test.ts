import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, Text } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import {
  buildCalloutIndex,
  calloutContext,
  type CalloutType,
} from '../../src/shared/markdown/callouts';
import { calloutState } from '../../src/renderer/editor/callout-state';
import { renderDecisions } from '../../src/renderer/editor/live-preview/decisions';
import {
  livePreview,
  previewState,
  setSourceMode,
  setPreviewComposing,
  reconcilePreview,
} from '../../src/renderer/editor/live-preview/runtime';

const parser = createMarkdownSupport().language.parser;
function stateFor(source: string) {
  return EditorState.create({
    doc: Text.of(source.split('\n')),
    selection: { anchor: source.length },
    extensions: [createMarkdownSupport(), livePreview()],
  });
}
function contexts(index: ReturnType<typeof buildCalloutIndex>) {
  const result: Array<{ from: number; to: number; type: CalloutType }> = [];
  for (const cursor = index.contexts.iter(); cursor.value; cursor.next())
    result.push({ from: cursor.from, to: cursor.to, type: cursor.value.type });
  return result;
}
describe('GitHub callout source semantics and incremental presentation', () => {
  it.each(['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'] as const)(
    'recognizes %s with exact original marker ranges',
    (type) => {
      const source = `> [!${type}]\n> 甲😀 **body**\n\nend`,
        state = stateFor(source),
        tree = parser.parse(source),
        quote = tree.topNode.getChild('Blockquote')!;
      const context = calloutContext(state.doc, quote);
      expect(context).toEqual({
        from: 0,
        to: source.indexOf('\n\nend'),
        type,
        marker: { from: 2, to: 5 + type.length },
      });
      const block = state.field(previewState).decisions.blockWidgets[0]!;
      expect(contexts(state.field(calloutState).index)).toEqual([
        { from: 0, to: source.indexOf('\n\nend'), type },
      ]);
      expect(block.callout).toEqual({ type, header: true });
      expect(
        block.lines
          .flatMap((line) => line.runs)
          .map((run) => run.text)
          .join(''),
      ).toBe('甲😀 body');
      expect(
        block.lines.flatMap((line) => line.runs).find((run) => run.text === 'body')?.styles,
      ).toContain('strong');
      expect(state.doc.toString()).toBe(source);
    },
  );
  it.each([
    '> [!unknown]\n> body',
    '> [!note]\n> body',
    '> [!NOTE] suffix\n> body',
    '> \\[!NOTE]\n> body',
    '> `[!NOTE]`\n> body',
    '> text\n> [!NOTE]\n> body',
    '>\n> [!NOTE]\n> body',
    '- > [!NOTE]\n  > body',
    '> > [!NOTE]\n> > body',
    '```\n> [!NOTE]\n> body\n```',
    '    > [!NOTE]\n    > body',
    '[!NOTE]\nbody',
  ])('keeps malformed or nested alert markers ordinary: %s', (source) => {
    const state = stateFor(source + '\n\nend');
    expect(contexts(state.field(calloutState).index)).toEqual([]);
    expect(state.field(previewState).decisions.blockWidgets.every((block) => !block.callout)).toBe(
      true,
    );
  });
  it('supports root indentation, whitespace, marker-only blocks and CRLF without rewriting', () => {
    const source = '   > [!TIP] \t\r\n\r\nend',
      state = stateFor(source);
    const block = state.field(previewState).decisions.blockWidgets[0]!;
    expect(block.callout).toEqual({ type: 'TIP', header: true });
    expect(block.lines).toEqual([]);
    expect(state.doc.toString()).toBe(source);
  });
  it('styles each paragraph in one container but expands only the selected paragraph', () => {
    const source = '> [!NOTE]\n> first\n>\n> second **bold**\n\nend',
      state = stateFor(source),
      tree = parser.parse(source);
    const blocks = state.field(previewState).decisions.blockWidgets;
    expect(blocks.map((block) => block.callout)).toEqual([
      { type: 'NOTE', header: true },
      { type: 'NOTE', header: false, gap: true },
      { type: 'NOTE', header: false },
    ]);
    const selected = renderDecisions(
      state.doc,
      tree,
      EditorSelection.single(source.indexOf('second') + 2),
      { sourceMode: false },
    );
    expect(selected.blockWidgets).toHaveLength(2);
    expect(selected.blockWidgets[1]?.callout?.gap).toBe(true);
    expect(selected.blockWidgets[0]?.callout?.header).toBe(true);
    expect(selected.blockWidgets[0]?.to).toBe(source.indexOf('\n>\n'));
  });
  it('reveals only a blank quote line when its own source position is selected', () => {
    const source = '> [!NOTE]\n> first\n>\n> second\n\nend',
      state = stateFor(source);
    const gap = source.indexOf('\n>\n') + 1;
    const decisions = renderDecisions(
      state.doc,
      parser.parse(source),
      EditorSelection.single(gap),
      { sourceMode: false },
    );
    expect(decisions.blockWidgets.map((block) => block.callout)).toEqual([
      { type: 'NOTE', header: true },
      { type: 'NOTE', header: false },
    ]);
    expect(decisions.blockWidgets.every((block) => block.to < gap || block.from > gap)).toBe(true);
    expect(state.doc.toString()).toBe(source);
  });
  it('keeps headings, tasks and tables styled inside an alert while preserving their independent source units', () => {
    const source =
        '> [!WARNING]\n>\n> ## Header\n>\n> - [ ] task\n>\n> | A |\n> | - |\n> | B |\n\nend',
      state = stateFor(source);
    const blocks = state.field(previewState).decisions.blockWidgets;
    expect(blocks.filter((block) => !block.callout?.gap).map((block) => block.kind)).toEqual([
      'quote',
      'heading',
      'list-item',
      'table',
    ]);
    expect(
      blocks.filter((block) => block.callout?.gap).map(({ from, to }) => ({ from, to })),
    ).toEqual([
      { from: 13, to: 14 },
      { from: 27, to: 28 },
    ]);
    // The third blank quote line is already owned and hidden by the list item.
    expect(
      blocks
        .find((block) => block.kind === 'list-item')
        ?.lines.at(-1)
        ?.runs.map((run) => run.text)
        .join('')
        .trim(),
    ).toBe('');
    expect(blocks.map((block) => block.callout?.type)).toEqual([
      'WARNING',
      'WARNING',
      'WARNING',
      'WARNING',
      'WARNING',
      'WARNING',
    ]);
    expect(blocks.filter((block) => block.callout?.header)).toHaveLength(1);
    for (let i = 1; i < blocks.length; i++)
      expect(blocks[i]!.from).toBeGreaterThanOrEqual(blocks[i - 1]!.to);
  });
  it('keeps code and nested alert-looking text literal inside a valid outer alert', () => {
    const source = '> [!NOTE]\n>\n> ```\n> [!CAUTION]\n> ```\n>\n> > [!TIP]\n> > nested\n\nend',
      state = stateFor(source);
    const blocks = state.field(previewState).decisions.blockWidgets;
    expect(blocks.every((block) => block.callout?.type === 'NOTE')).toBe(true);
    expect(
      blocks
        .flatMap((block) => block.lines.flatMap((line) => line.runs))
        .map((run) => run.text)
        .join(''),
    ).toContain('[!TIP]');
    expect(
      blocks.every(
        (block) => block.to <= source.indexOf('> ```') || block.from > source.lastIndexOf('> ```'),
      ),
    ).toBe(true);
  });
  it('changes all remote paragraph styles when only the type changes, without text mutations elsewhere', () => {
    const source = '> [!NOTE]\n> first\n>\n> second\n>\n> third\n\nend';
    let state = stateFor(source);
    state = state.update({ changes: { from: 4, to: 8, insert: 'TIP' } }).state;
    expect(
      state.field(calloutState).index.changedRanges,
      JSON.stringify(contexts(state.field(calloutState).index)),
    ).not.toEqual([]);
    expect(
      state.field(previewState).decisions.blockWidgets.map((block) => block.callout?.type),
    ).toEqual(['TIP', 'TIP', 'TIP', 'TIP', 'TIP']);
    expect(state.field(calloutState).index.changedRanges).not.toEqual([]);
    expect(state.doc.toString()).toBe(source.replace('[!NOTE]', '[!TIP]'));
    state = state.update({ changes: { from: 4, to: 7, insert: 'OTHER' } }).state;
    expect(state.field(previewState).decisions.blockWidgets.every((block) => !block.callout)).toBe(
      true,
    );
  });
  it('does not dirty the complete container for an ordinary body insertion', () => {
    const source = '> [!NOTE]\n> first\n>\n> second\n\nend';
    let state = stateFor(source);
    state = state.update({ changes: { from: source.indexOf('second') + 2, insert: '😀' } }).state;
    expect(state.field(calloutState).index.changedRanges).toEqual([]);
    expect(
      state.field(previewState).decisions.blockWidgets.map((block) => block.callout?.type),
    ).toEqual(['NOTE', 'NOTE', 'NOTE']);
  });
  it('removes inherited style after splitting a quote and adds it after joining quote containers', () => {
    const source = '> [!NOTE]\n> first\n>\n> second\n>\n> third\n\nend';
    let state = stateFor(source);
    const second = source.indexOf('> second');
    state = state.update({ changes: { from: second, to: second + 2, insert: '\n' } }).state;
    expect(state.field(previewState).decisions).toEqual(
      renderDecisions(state.doc, parser.parse(state.doc.toString()), state.selection, {
        sourceMode: false,
      }),
    );
    const third = state
      .field(previewState)
      .decisions.blockWidgets.find((block) =>
        block.lines.some((line) => line.runs.some((run) => run.text.includes('third'))),
      );
    expect(third?.callout).toBeUndefined();
    state = state.update({ changes: { from: second, to: second + 1, insert: '> ' } }).state;
    expect(
      state.field(previewState).decisions.blockWidgets.map((block) => block.callout?.type),
    ).toEqual(['NOTE', 'NOTE', 'NOTE', 'NOTE', 'NOTE']);
  });
  it('does not let following ordinary quotes or metadata acquire the previous alert type', () => {
    const source = '---\n# > [!NOTE]\n---\n\n> [!TIP]\n> alert\n\nplain\n\n> ordinary\n\nend',
      state = stateFor(source);
    expect(contexts(state.field(calloutState).index)).toHaveLength(1);
    expect(
      state.field(previewState).decisions.blockWidgets.filter((block) => block.callout),
    ).toHaveLength(1);
  });
  it('selection-only changes reuse the context index and reverse selection/source mode expose exact original text', () => {
    const source = '> [!CAUTION]\n> **body**\n\nend';
    let state = stateFor(source);
    const previous = state.field(calloutState);
    state = state.update({ selection: EditorSelection.single(source.length, 0) }).state;
    expect(state.field(calloutState)).toBe(previous);
    expect(state.field(previewState).decisions.blockWidgets).toEqual([]);
    state = state.update({ effects: setSourceMode.of(true) }).state;
    expect(state.doc.toString()).toBe(source);
    expect(state.selection.main.anchor).toBe(source.length);
    expect(state.selection.main.head).toBe(0);
  });
  it('freezes inherited styles during synthetic composition and refreshes all paragraphs after reconciliation', () => {
    const source = '> [!NOTE]\n> first\n>\n> second\n\nend';
    let state = stateFor(source);
    state = state.update({ effects: setPreviewComposing.of(true) }).state;
    state = state.update({ changes: { from: 4, to: 8, insert: 'TIP' } }).state;
    expect(
      state.field(previewState).decisions.blockWidgets.map((block) => block.callout?.type),
    ).toEqual(['NOTE', 'NOTE', 'NOTE']);
    state = state.update({
      effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)],
    }).state;
    expect(
      state.field(previewState).decisions.blockWidgets.map((block) => block.callout?.type),
    ).toEqual(['TIP', 'TIP', 'TIP']);
  });
  it('keeps incomplete parsed containers ordinary until public parsing completes', () => {
    const source = '> [!NOTE]\n> first\n>\n> second\n\nend',
      state = stateFor(source),
      tree = parser.parse(source);
    expect(
      renderDecisions(state.doc, tree, state.selection, {
        sourceMode: false,
        parsedTo: 18,
      }).blockWidgets.every((block) => !block.callout),
    ).toBe(true);
  });
  it('matches fresh indices and decisions after 700 seeded marker/container boundary edits', () => {
    let state = stateFor('> [!NOTE]\n> first **bold**\n>\n> second\n\n> [!TIP]\n> advice\n\nend'),
      seed = 0x87ac;
    for (let i = 0; i < 700; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const from = seed % (state.doc.length + 1),
        to = Math.min(state.doc.length, from + ((seed >>> 8) % 3));
      state = state.update({
        changes: {
          from,
          to,
          insert: ['>', '\n', ' ', '[!TIP]', '[!NOTE]', '[', ']', '*', '😀', '`'][i % 10]!,
        },
      }).state;
      const current = state.field(calloutState),
        preview = state.field(previewState);
      expect(contexts(current.index), `prefix index ${i}`).toEqual(
        contexts(buildCalloutIndex(state.doc, current.tree, current.parsedTo)),
      );
      expect(preview.decisions, `prefix decisions ${i}`).toEqual(
        renderDecisions(state.doc, preview.tree, state.selection, {
          sourceMode: false,
          parsedTo: preview.parsedTo,
        }),
      );
      expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
      state = state.update({}).state;
      expect(state.field(previewState).decisions, `complete decisions ${i}`).toEqual(
        renderDecisions(state.doc, parser.parse(state.doc.toString()), state.selection, {
          sourceMode: false,
        }),
      );
    }
  });
});
