import { describe, expect, it } from 'vitest';
import { EditorState, EditorSelection, Text } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { inlineSemanticSpans } from '../../src/shared/markdown/inline-projection';
import { headingText, buildDocumentOutline } from '../../src/shared/markdown/document-outline';
import { renderDecisions } from '../../src/renderer/editor/live-preview/decisions';
import {
  livePreview,
  previewState,
  setPreviewComposing,
  setSourceMode,
} from '../../src/renderer/editor/live-preview/runtime';
import {
  inputOptions,
  setInputOptions,
  smartPunctuationMode,
} from '../../src/renderer/editor/input-options';
import { automaticPairs, pairedInputTransaction } from '../../src/renderer/editor/input-pairs';
import { smartInputRuns, smartInputTransaction } from '../../src/renderer/editor/smart-input';
import type { SmartPunctuationMode } from '../../src/shared/markdown/smart-punctuation';
import { typographyAtoms } from '../../src/shared/markdown/smart-punctuation';

const parser = createMarkdownSupport().language.parser;
function projected(source: string) {
  const doc = Text.of(source.split('\n')),
    tree = parser.parse(source);
  const edits = inlineSemanticSpans(
    doc,
    tree.topNode,
    doc.length,
    undefined,
    undefined,
    'render',
  ).filter((span) => span.kind === 'typography');
  let value = source;
  for (const edit of [...edits].sort((a, b) => b.from - a.from))
    value = value.slice(0, edit.from) + edit.widget!.text + value.slice(edit.to);
  return { value, edits, doc, tree };
}
function create(
  doc = '',
  mode: SmartPunctuationMode = 'input',
  ranges: Array<[number, number]> = [[doc.length, doc.length]],
) {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.create(ranges.map(([a, h]) => EditorSelection.range(a, h))),
    extensions: [
      createMarkdownSupport({ addKeymap: false }),
      inputOptions,
      automaticPairs,
      smartInputRuns,
      history(),
      livePreview(),
      EditorState.allowMultipleSelections.of(true),
    ],
  });
  state = state.update({ effects: setInputOptions.of({ smartPunctuation: mode }) }).state;
  return state;
}
function type(state: EditorState, text: string) {
  const spec = pairedInputTransaction(state, text) || smartInputTransaction(state, text);
  return state.update(spec || state.replaceSelection(text)).state;
}

describe('shared smart punctuation projection', () => {
  it.each([
    ['He said "hello".', 'He said “hello”.'],
    ["don't 'quote'", 'don’t ‘quote’'],
    ['甲😀 "乙"', '甲😀 “乙”'],
    ['word -- next --- done...', 'word – next — done…'],
    ['word--...', 'word–…'],
    ['word ---- .....', 'word ---- .....'],
    ['-- at start', '-- at start'],
    ['**"bold"** and *\'italic\'*', '**“bold”** and *‘italic’*'],
    ['**word**" and =="mark"==', '**word**” and ==“mark”=='],
    ['<u>"text"...</u>', '<u>“text”…</u>'],
  ])('projects %s', (source, expected) => {
    const result = projected(source);
    expect(result.value).toBe(expected);
    expect(result.doc.toString()).toBe(source);
    for (const span of result.edits) {
      expect(span.to).toBeGreaterThan(span.from);
      expect(source.slice(span.from, span.to)).toMatch(/^["'.-]+$/);
    }
    expect(projected(result.value).value).toBe(result.value);
  });
  it.each([
    '`"code" -- ...`',
    '```md\n"code" -- ...\n```',
    '    "code" -- ...',
    '$"x" -- ...$',
    '$$\n"x" -- ...\n$$',
    '---\ntitle: "x" -- ...\n---',
    'https://example.test/a--b.../end',
    '[link](https://x.test/a--b "title...")',
    '<span title="x -- ...">plain</span>',
    '<a title="unfinished...',
    '<code>"literal" -- ...</code>',
    '<kbd>"literal" -- ...</kbd>',
    '<!-- "comment" -- ... -->',
    '\\"escaped\\"',
    ':smile:',
  ])('protects %s', (source) => {
    expect(projected(source).value).toBe(source);
  });
  it('projects footnote body text while keeping its source label unchanged', () => {
    expect(projected('[^a--]: "definition"\n\nend').value).toBe('[^a--]: “definition”\n\nend');
  });
  it('converts trailing sentence punctuation outside an autolink without changing its target', () => {
    const result = projected('visit https://example.test/a--b...');
    expect(result.value).toBe('visit https://example.test/a--b…');
    const span = inlineSemanticSpans(result.doc, result.tree.topNode).find(
      (span) => span.mark?.style === 'link',
    );
    expect(span?.mark?.href).toBe('https://example.test/a--b');
  });
  it.each([
    ['www.example.test/a--b', 'http://www.example.test/a--b'],
    ['foo+bar@example.test', 'mailto:foo+bar@example.test'],
    ['https://example.test/a--b.../end', 'https://example.test/a--b.../end'],
  ])('retains the GFM target of %s', (source, href) => {
    const value = projected(source),
      spans = inlineSemanticSpans(value.doc, value.tree.topNode);
    expect(
      spans.filter((span) => span.mark?.style === 'link').map((span) => span.mark!.href),
    ).toEqual([href]);
    expect(value.value).toBe(source);
  });
  it('keeps table widget identity sensitive to projected punctuation and leaves heading anchors unchanged', () => {
    const source = '[TOC]\n\n# "Title"...\n\n| A | B |\n| - | - |\n| "cell"... | x |\n\nend',
      doc = Text.of(source.split('\n')),
      tree = parser.parse(source),
      outline = buildDocumentOutline(doc, tree);
    const decide = (typography: SmartPunctuationMode) =>
      renderDecisions(doc, tree, EditorSelection.single(source.length), {
        sourceMode: false,
        typography,
        outline,
      });
    const off = decide('off'),
      render = decide('render');
    expect(
      render.blockWidgets.find((widget) => widget.kind === 'toc')!.directory!.entries[0],
    ).toEqual({ ...outline.entries[0], text: '“Title”…' });
    expect(outline.entries[0]!.text).toBe('"Title"...');
    expect(render.blockWidgets.find((widget) => widget.kind === 'table')!.key).not.toBe(
      off.blockWidgets.find((widget) => widget.kind === 'table')!.key,
    );
    expect(JSON.stringify(render.blockWidgets.find((widget) => widget.kind === 'table'))).toContain(
      '…',
    );
    const heading = tree.topNode.getChild('ATXHeading1')!;
    expect(headingText(doc, heading, undefined, 'render')).toBe('“Title”…');
  });
});

describe('smart punctuation source transactions', () => {
  it.each([
    '`code`',
    '```js\ncode\n```',
    '<code>literal</code>',
    '<kbd>literal</kbd>',
    '$x$',
    '$$',
    '<a title=',
  ])('does not rewrite punctuation inside protected input %s', (sample) => {
    const at = sample.startsWith('```')
      ? sample.indexOf('code') + 2
      : sample.startsWith('`')
        ? 3
        : sample.startsWith('<code>')
          ? 8
          : sample.startsWith('<kbd>')
            ? 7
            : sample.startsWith('$')
              ? 1
              : sample.length;
    const state = create(sample, 'input', [[at, at]]);
    expect(smartInputTransaction(state, '"')).toBe(false);
  });
  it.each([
    ['"word"', '“word”'],
    ["don't", 'don’t'],
    ["'word'", '‘word’'],
    ['word --', 'word –'],
    ['word ---', 'word —'],
    ['word...', 'word…'],
    ['word....', 'word....'],
    ['word ----', 'word ----'],
  ])('types %s', (typed, expected) => {
    let state = create();
    for (const character of typed) state = type(state, character);
    expect(state.doc.toString()).toBe(expected);
  });
  it('honors disabled pairing while retaining smart quote conversion', () => {
    let state = create();
    state = state.update({ effects: setInputOptions.of({ bracketPairs: false }) }).state;
    state = type(state, '"');
    expect(state.doc.toString()).toBe('“');
    for (const character of 'word"') state = type(state, character);
    expect(state.doc.toString()).toBe('“word”');
  });
  it.each(['off', 'render'] as const)('never rewrites source in %s mode', (mode) => {
    let state = create('', mode);
    for (const character of 'word -- ...') state = type(state, character);
    expect(state.doc.toString()).toBe('word -- ...');
  });
  it.each(['--', '---', '- ---', '> ---', '1. --'])(
    'preserves structural marker sequences %s',
    (typed) => {
      let state = create();
      for (const character of typed) state = type(state, character);
      expect(state.doc.toString()).toBe(typed);
    },
  );
  it('does not rewrite bulk insertion or a read-only state', () => {
    const state = create();
    expect(smartInputTransaction(state, 'word...')).toBe(false);
    const readonly = EditorState.create({
      doc: 'word..',
      selection: { anchor: 6 },
      extensions: [
        createMarkdownSupport(),
        inputOptions,
        smartInputRuns,
        smartPunctuationMode.of('input'),
        EditorState.readOnly.of(true),
      ],
    });
    expect(smartInputTransaction(readonly, '.')).toBe(false);
  });
  it('restores every raw dot in one undo after conversion', () => {
    let state = create('word..');
    state = type(state, '.');
    expect(state.doc.toString()).toBe('word…');
    expect(
      undo({
        state,
        dispatch: (tr) => {
          state = tr.state;
        },
      }),
    ).toBe(true);
    expect(state.doc.toString()).toBe('word..');
  });
  it('maps and extends every concurrent punctuation sequence', () => {
    let state = create('a. b.', 'input', [
      [2, 2],
      [5, 5],
    ]);
    state = type(state, '.');
    state = type(state, '.');
    expect(state.doc.toString()).toBe('a… b…');
    state = type(state, '.');
    expect(state.doc.toString()).toBe('a.... b....');
    expect(state.selection.ranges.map((range) => range.head)).toEqual([5, 11]);
  });
});

describe('preview configuration and composition', () => {
  it('represents ordinary 100k text as literal runs instead of one allocation per character', () => {
    const source = 'word '.repeat(20000) + '"quote" -- ...',
      doc = Text.of([source]),
      tree = parser.parse(source),
      root = tree.topNode.getChild('Paragraph')!;
    const atoms = typographyAtoms(doc, root, inlineSemanticSpans(doc, root));
    expect(atoms.length).toBeLessThan(20);
    expect(atoms.map((atom) => atom.text).join('')).toBe(source);
    expect(projected(source).value).toBe('word '.repeat(20000) + '“quote” – …');
  });
  it('changes only presentation, keeps source mode literal, and does not reuse another typography cache', () => {
    const source = 'word "quote" -- ...\n\nend';
    let state = create(source, 'off');
    const initial = state.doc;
    for (const mode of ['render', 'off', 'render', 'input'] as const) {
      state = state.update({ effects: setInputOptions.of({ smartPunctuation: mode }) }).state;
      expect(state.doc).toBe(initial);
      expect(
        state
          .field(previewState)
          .decisions.inlineWidgets.some((widget) => widget.kind === 'typography'),
      ).toBe(mode === 'render');
    }
    state = state.update({
      effects: [setInputOptions.of({ smartPunctuation: 'render' }), setSourceMode.of(true)],
    }).state;
    expect(state.field(previewState).decisions.inlineWidgets).toEqual([]);
    expect(state.doc).toBe(initial);
  });
  it('freezes option changes during composition and reconciles after commit without another key', () => {
    let state = create('word "quote" ...\n\nend', 'render');
    const before = state.field(previewState).decisions;
    state = state.update({ effects: setPreviewComposing.of(true) }).state;
    state = state.update({ effects: setInputOptions.of({ smartPunctuation: 'off' }) }).state;
    expect(state.field(previewState).decisions).toEqual(before);
    state = state.update({ effects: setPreviewComposing.of(false) }).state;
    expect(
      state
        .field(previewState)
        .decisions.inlineWidgets.some((widget) => widget.kind === 'typography'),
    ).toBe(false);
  });
  it('matches fresh decisions across 500 seeded delimiter edits and strategy changes', () => {
    let state = create('# "Title"...\n\nword -- next... and **"bold"**\n\nend', 'render'),
      seed = 7343;
    for (let index = 0; index < 500; index++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const from = seed % (state.doc.length + 1),
        insert = ['.', '-', '"', "'", '😀', '*', ' '][seed % 7]!;
      state = state.update({
        changes: { from, to: Math.min(state.doc.length, from + (index % 3 === 0 ? 1 : 0)), insert },
        effects:
          index % 17 === 0
            ? setInputOptions.of({ smartPunctuation: index % 34 === 0 ? 'off' : 'render' })
            : [],
      }).state;
      expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
      state = state.update({}).state;
      const current = state.field(previewState),
        fresh = renderDecisions(state.doc, syntaxTree(state), state.selection, {
          sourceMode: current.sourceMode,
          typography: state.facet(smartPunctuationMode),
        });
      expect(current.decisions).toEqual(fresh);
    }
  });
});
