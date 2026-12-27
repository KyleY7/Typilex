import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, Text } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { commonmarkLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import {
  renderDecisions,
  selectionPresentationUnchanged,
} from '../../src/renderer/editor/live-preview/decisions';
import { livePreview, previewState } from '../../src/renderer/editor/live-preview/runtime';
import { inlineNodeSemantics, inlineStyleFor } from '../../src/shared/markdown/inline-semantics';

function decide(input: string) {
  const source = 'before ' + input + ' after\n\nend';
  const doc = Text.of(source.split('\n'));
  const tree = createMarkdownSupport().language.parser.parse(source);
  const selection = EditorSelection.single(source.length);
  const result = renderDecisions(doc, tree, selection, { sourceMode: false });
  return { source, doc, tree, result, selection };
}

describe('extended inline grammar and shared source semantics', () => {
  it('does not infer styles from Object prototype names in a custom grammar', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'Unknown'])
      expect(inlineStyleFor(name)).toBeUndefined();
  });

  it('honors nested remove arrays for added rules and the short GFM table repair', () => {
    const support = createMarkdownSupport({
      extensions: [[{ remove: ['Highlight', 'Subscript'] }], { remove: ['Superscript', 'Table'] }],
    });
    const tree = support.language.parser.parse('==x== H~2~O X^2^\n\nA | B\n- | -\nx | y');
    expect(tree.toString()).not.toMatch(/Highlight|Subscript|Superscript|Table/);
  });
  it.each([
    ['==highlight==', [['highlight', 'highlight']]],
    ['H~2~O', [['subscript', '2']]],
    ['X^2^', [['superscript', '2']]],
    [
      '~~strike~~ ~sub~ ^sup^',
      [
        ['strike', 'strike'],
        ['subscript', 'sub'],
        ['superscript', 'sup'],
      ],
    ],
    [
      '==**bold**==',
      [
        ['highlight', '**bold**'],
        ['strong', 'bold'],
      ],
    ],
    [
      '**==nested==**',
      [
        ['strong', '==nested=='],
        ['highlight', 'nested'],
      ],
    ],
    ['a==中文😀==b', [['highlight', '中文😀']]],
    [
      '==first== ==second==',
      [
        ['highlight', 'first'],
        ['highlight', 'second'],
      ],
    ],
  ])('interprets nonempty %s with original UTF-16 ranges', (input, expected) => {
    const { result, doc, source } = decide(input);
    expect(
      result.styleMarks.map((mark) => [mark.style, doc.sliceString(mark.from, mark.to)]),
    ).toEqual(expected);
    expect(doc.toString()).toBe(source);
    for (const range of [...result.styleMarks, ...result.hiddenRanges]) {
      expect(range.from).toBeGreaterThanOrEqual(7);
      expect(range.to).toBeLessThanOrEqual(7 + input.length);
    }
  });

  it.each([
    '==',
    '====',
    '===x===',
    '== x==',
    '==x ==',
    '\\==literal==',
    '^two words^',
    '~two words~',
    '^^',
    '~~',
  ])('keeps empty, unpaired, escaped or protected syntax literal: %s', (input) => {
    expect(decide(input).result.styleMarks).toEqual([]);
    expect(decide(input).result.hiddenRanges).toEqual(
      input.startsWith('\\') ? [{ from: 7, to: 8, kind: 'escape' }] : [],
    );
  });

  it('leaves ordinary fenced code literal and keeps CommonMark base unextended', () => {
    const source = '```\n==x== H~2~O X^2^\n```\n\nend';
    const state = EditorState.create({
      doc: source,
      selection: { anchor: source.length },
      extensions: [createMarkdownSupport(), livePreview()],
    });
    expect(state.field(previewState).decisions.styleMarks).toEqual([]);
    const commonmark = createMarkdownSupport({ base: commonmarkLanguage });
    expect(commonmark.language.parser.parse('==x== H~2~O X^2^').toString()).not.toMatch(
      /Highlight|Subscript|Superscript/,
    );
    const disabled = createMarkdownSupport({
      extensions: { remove: ['Highlight', 'Subscript', 'Superscript'] },
    });
    expect(disabled.language.parser.parse('==x== H~2~O X^2^').toString()).not.toMatch(
      /Highlight|Subscript|Superscript/,
    );
  });

  it('keeps extension markers inside inline code literal while preserving the code style itself', () => {
    const { result, doc } = decide('`==code== H~2~O X^2^`');
    expect(
      result.styleMarks.map((mark) => [mark.style, doc.sliceString(mark.from, mark.to)]),
    ).toEqual([['code', '==code== H~2~O X^2^']]);
    expect(result.hiddenRanges.map((range) => doc.sliceString(range.from, range.to))).toEqual([
      '`',
      '`',
    ]);
  });

  it.each(['==甲😀==', '~a\\ b~', '^a\\ b^'])(
    'reveals the complete active syntax %s and restores inactive semantics without editing',
    (input) => {
      const { doc, tree, result, selection } = decide(input);
      expect(result.styleMarks).toHaveLength(1);
      let node = tree.resolveInner(result.styleMarks[0]!.from, 1);
      while (!inlineStyleFor(node.name) && node.parent) node = node.parent;
      expect(inlineStyleFor(node.name)).toBeDefined();
      for (const position of [node.from, result.styleMarks[0]!.from + 1, node.to]) {
        const active = EditorSelection.single(position);
        expect(renderDecisions(doc, tree, active, { sourceMode: false }).styleMarks).toEqual([]);
        expect(renderDecisions(doc, tree, active, { sourceMode: false }).hiddenRanges).toEqual([]);
        expect(
          selectionPresentationUnchanged(doc, tree, selection, active, { sourceMode: false }),
        ).toBe(false);
      }
      if (input.includes('\\ '))
        expect(result.hiddenRanges.map((range) => doc.sliceString(range.from, range.to))).toEqual([
          input[0],
          '\\',
          input.at(-1),
        ]);
    },
  );

  it('uses the same node interpretation in the shared adapter and renderer', () => {
    const { doc, tree, result } = decide(
      '**bold** *em* `code` ~~strike~~ [link](https://example.com) ==mark== H~2~O X^2^',
    );
    const nodes: SyntaxNode[] = [];
    tree.iterate({
      enter(ref) {
        if (inlineStyleFor(ref.name)) nodes.push(ref.node);
      },
    });
    // A URL destination inside an explicit link is not a second standalone link.
    const semantics = nodes
      .map((node) => inlineNodeSemantics(doc, node))
      .filter((item) => item !== undefined);
    expect(semantics.map((item) => item.mark)).toEqual(result.styleMarks);
    expect(semantics.flatMap((item) => item.hidden).sort((a, b) => a.from - b.from)).toEqual(
      result.hiddenRanges,
    );
  });

  it('keeps two active reverse selections source while a third inline remains rendered', () => {
    const { doc, tree, source } = decide('==mark== H~2~O X^2^');
    const selection = EditorSelection.create([
      EditorSelection.range(12, 10),
      EditorSelection.range(source.indexOf('^') + 2, source.indexOf('^') + 1),
    ]);
    const result = renderDecisions(doc, tree, selection, { sourceMode: false });
    expect(result.styleMarks.map((mark) => mark.style)).toEqual(['subscript']);
  });

  it('renders extended styles in real table payloads through the same semantics', () => {
    const source = 'A | B\n- | -\n==甲😀== | H~2~O X^2^\n\nend';
    const doc = Text.of(source.split('\n'));
    const tree = createMarkdownSupport().language.parser.parse(source);
    const result = renderDecisions(doc, tree, EditorSelection.single(source.length), {
      sourceMode: false,
    });
    const cells = result.blockWidgets[0]!.table!.rows[1]!.cells;
    expect(cells.map((cell) => cell.runs.map((run) => run.text).join(''))).toEqual([
      '甲😀',
      'H2O X2',
    ]);
    expect(cells[0]!.runs[0]!.styles).toEqual(['highlight']);
    expect(cells[1]!.runs.flatMap((run) => run.styles)).toEqual(['subscript', 'superscript']);
  });

  it('matches complete fresh decisions through 120 incremental edits across extension delimiters', () => {
    let state = EditorState.create({
      doc: '==mark== H~2~O X^2^ ~~strike~~\n\n'.repeat(12) + 'end',
      selection: { anchor: 1 },
      extensions: [createMarkdownSupport(), livePreview()],
    });
    let random = 19;
    for (let index = 0; index < 120; index++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const from = random % (state.doc.length + 1);
      const to = Math.min(state.doc.length, from + (index % 3 === 0 ? 1 : 0));
      const insert = ['=', '~', '^', '😀', '\\', ' ', '\n'][index % 7]!;
      state = state.update({ changes: { from, to, insert } }).state;
      const preview = state.field(previewState);
      expect(preview.decisions, `parsed prefix ${index}`).toEqual(
        renderDecisions(state.doc, preview.tree, state.selection, {
          sourceMode: false,
          parsedTo: preview.parsedTo,
        }),
      );
      expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
      state = state.update({}).state;
      const expected = renderDecisions(
        state.doc,
        createMarkdownSupport().language.parser.parse(state.doc.toString()),
        state.selection,
        { sourceMode: false },
      );
      expect(state.field(previewState).decisions, `increment ${index}`).toEqual(expected);
    }
  });
});
