import { describe, expect, it, vi } from 'vitest';
import { EditorSelection, EditorState, RangeSet, Text } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { inlineSemanticSpans, projectInline } from '../../src/shared/markdown/inline-projection';
import {
  renderDecisions,
  selectionPresentationUnchanged,
} from '../../src/renderer/editor/live-preview/decisions';
import {
  livePreview,
  previewState,
  setPreviewComposing,
  reconcilePreview,
  setSourceMode,
  inlineDecorationsForView,
} from '../../src/renderer/editor/live-preview/runtime';

function input(source: string, anchor = source.length) {
  const doc = Text.of(source.split('\n'));
  const tree = createMarkdownSupport().language.parser.parse(source);
  const selection = EditorSelection.single(anchor);
  const result = renderDecisions(doc, tree, selection, { sourceMode: false });
  return { doc, tree, selection, result };
}
function stateFor(source: string) {
  return EditorState.create({
    doc: source,
    selection: { anchor: source.length },
    extensions: [
      createMarkdownSupport(),
      livePreview(),
      EditorState.allowMultipleSelections.of(true),
    ],
  });
}
const fresh = (state: EditorState) =>
  renderDecisions(
    state.doc,
    createMarkdownSupport().language.parser.parse(state.doc.toString()),
    state.selection,
    { sourceMode: state.field(previewState).sourceMode },
  );

describe('shared inert inline projection and exact UTF-16 ranges', () => {
  it.each([
    ['before ` x ` after', 'before x after'],
    ['before ` a\n  b ` after', 'before a   b after'],
    ['> before ` a\n>   b ` after', 'before a   b after'],
    ['- before `a\n    b` after', 'before a   b after'],
    ['> before `\na\n> ` after', 'before a after'],
  ])('normalizes code display without dropping logical content: %s', (text, expected) => {
    const source = text + '\n\nend',
      { doc, tree, result } = input(source);
    let actual: string;
    if (result.blockWidgets.length)
      actual = result.blockWidgets[0]!.lines.map((l) => l.runs.map((r) => r.text).join('')).join(
        '\n',
      );
    else {
      const root = tree.topNode.firstChild!;
      const projected = projectInline(inlineSemanticSpans(doc, root));
      const edits = [
        ...projected.hiddenRanges.map((r) => ({ ...r, text: '' })),
        ...projected.inlineWidgets,
      ].sort((a, b) => a.from - b.from);
      let at = root.from;
      actual = '';
      for (const e of edits) {
        if (e.from < at) continue;
        actual += doc.sliceString(at, e.from) + e.text;
        at = e.to;
      }
      actual += doc.sliceString(at, root.to);
    }
    expect(actual).toBe(expected);
    expect(doc.toString()).toBe(source);
  });
  it('keeps ordinary code text directly mapped and restores normalized code as one focus group', () => {
    const source = 'A ` x\ny ` B\n\nend',
      { doc, tree } = input(source);
    const spans = inlineSemanticSpans(doc, tree.topNode),
      code = spans.find((s) => s.mark?.style === 'code')!;
    expect(projectInline(spans).inlineWidgets).toMatchObject([
      { kind: 'code-space', from: 5, to: 6, text: ' ' },
    ]);
    for (let p = code.from; p <= code.to; p++)
      expect(projectInline(spans, [{ from: p, to: p }])).toEqual({
        hiddenRanges: [],
        styleMarks: [],
        inlineWidgets: [],
      });
    expect(input('A `normal` B\n\nend').result.inlineWidgets).toEqual([]);
  });
  it('keeps dense entity source runs bounded, ordered and exact', () => {
    const source = '# ' + '&amp;'.repeat(10000) + '\n\nend';
    const { result } = input(source);
    const runs = result.blockWidgets[0]!.lines[0]!.runs;
    expect(runs).toHaveLength(10000);
    expect(runs.map((run) => run.text).join('')).toBe('&'.repeat(10000));
    expect(runs[0]).toMatchObject({ from: 2, to: 7, atomic: true });
    expect(runs.at(-1)).toMatchObject({ from: 49997, to: 50002, atomic: true });
  });

  it('uses only complete prefix sections when projection is supplied a larger tree', () => {
    const source = 'A &amp; Z\n\nB &lt; Z\n\nend';
    const { doc, tree } = input(source);
    const result = projectInline(inlineSemanticSpans(doc, tree.topNode, 9));
    expect(result.inlineWidgets.map((widget) => [widget.from, widget.to, widget.text])).toEqual([
      [2, 7, '&'],
    ]);
  });
  it.each([
    ['u', 'underline'],
    ['ins', 'underline'],
    ['sub', 'subscript'],
    ['sup', 'superscript'],
    ['kbd', 'keyboard'],
    ['mark', 'highlight'],
    ['b', 'strong'],
    ['strong', 'strong'],
    ['em', 'emphasis'],
    ['i', 'emphasis'],
    ['del', 'strike'],
    ['s', 'strike'],
    ['code', 'code'],
  ])('projects the %s whitelist pair as %s and drops source attributes', (tag, style) => {
    const source = `before <${tag} onclick="bad()" style="color:red" src="https://invalid.test">甲😀</${tag}> after\n\nend`;
    const { doc, result } = input(source);
    expect(
      result.styleMarks.map((mark) => [mark.style, doc.sliceString(mark.from, mark.to)]),
    ).toEqual([[style, '甲😀']]);
    expect(result.hiddenRanges.map((range) => source.slice(range.from, range.to))).toEqual([
      source.slice(7, source.indexOf('甲')),
      `</${tag}>`,
    ]);
    expect(result.inlineWidgets).toEqual([]);
    expect(doc.toString()).toBe(source);
  });

  it('uses exact hand-authored ranges around a surrogate pair', () => {
    const { result } = input('before <u>甲😀</u> after\n\nend');
    expect(result.hiddenRanges).toEqual([
      { from: 7, to: 10, kind: 'underline' },
      { from: 13, to: 17, kind: 'underline' },
    ]);
    expect(result.styleMarks).toEqual([{ from: 10, to: 13, style: 'underline' }]);
  });

  it.each([
    '<u>',
    '<u/>',
    '<u></u>',
    '<u>open',
    '</u>close',
    '<u><sup>x</u></sup>',
    '<x-custom>x</x-custom>',
    '<script>bad()</script>',
    '<img src="https://invalid.test">',
  ])('leaves empty, unclosed, crossed or non-whitelisted markup literal: %s', (text) => {
    const { result } = input('before ' + text + ' after\n\nend');
    expect(result.hiddenRanges).toEqual([]);
    expect(result.styleMarks).toEqual([]);
    expect(result.inlineWidgets).toEqual([]);
  });

  it('does not pair tags across paragraphs, code fences or table cell boundaries', () => {
    for (const source of [
      'before <u>first\n\nsecond</u>\n\nend',
      'before <u>first\n\n```\ncode\n```\n\nsecond</u>\n\nend',
    ]) {
      expect(input(source).result.styleMarks).toEqual([]);
    }
    const source = '| A | B |\n| - | - |\n| <u>left | right</u> |\n\nend';
    const cells = input(source).result.blockWidgets[0]!.table!.rows[1]!.cells;
    expect(cells.flatMap((cell) => cell.runs.flatMap((run) => run.styles))).toEqual([]);
    expect(cells.map((cell) => cell.runs.map((run) => run.text).join(''))).toEqual([
      '<u>left',
      'right</u>',
    ]);
  });

  it.each(['&amp;', '&#38;', '&#x1F600;', '&NotEqualTilde;', '&lt;', '&#0;', '&#xD800;', '&#9;'])(
    'decodes recognized entity %s once without creating HTML',
    (entity) => {
      const { result, doc, tree } = input(`A ${entity} Z\n\nend`);
      expect(result.inlineWidgets).toHaveLength(1);
      const widget = result.inlineWidgets[0]!;
      expect([widget.from, widget.to, widget.kind]).toEqual([2, 2 + entity.length, 'entity']);
      expect(widget.key).toBe(JSON.stringify(['entity', entity, widget.text]));
      expect(projectInline(inlineSemanticSpans(doc, tree.topNode)).inlineWidgets).toEqual(
        result.inlineWidgets,
      );
      expect(doc.sliceString(widget.from, widget.to)).toBe(entity);
    },
  );

  it('retains exact entity bounds and does not recursively decode resulting entity text', () => {
    const { result } = input('A &amp; &#x1F600; Z\n\nend');
    expect(
      result.inlineWidgets.map(({ from, to, kind, text }) => ({ from, to, kind, text })),
    ).toEqual([
      { from: 2, to: 7, kind: 'entity', text: '&' },
      { from: 8, to: 17, kind: 'entity', text: '😀' },
    ]);
    expect(input('A &amp;lt; Z\n\nend').result.inlineWidgets.map((range) => range.text)).toEqual([
      '&',
    ]);
    expect(input('A &notARealEntity; Z\n\nend').result.inlineWidgets).toEqual([]);
  });

  it.each(['<br>', '<BR/>', '<br class="x" onclick="bad()">', '<br\n title="x">'])(
    'represents %s as one controlled break, never attributes',
    (tag) => {
      const { result } = input('A ' + tag + ' Z\n\nend');
      expect(
        result.inlineWidgets.map(({ from, to, kind, text }) => ({ from, to, kind, text })),
      ).toEqual([{ from: 2, to: 2 + tag.length, kind: 'break', text: '\n' }]);
    },
  );

  it.each(['A <!--comment--> Z\n\nend', '<!--comment-->\n\nend', '<!--first\nsecond-->\n\nend'])(
    'projects only the comment delimiters in %j and keeps its body weakly styled',
    (source) => {
      const { result, doc } = input(source);
      expect(result.hiddenRanges.map((range) => doc.sliceString(range.from, range.to))).toEqual([
        '<!--',
        '-->',
      ]);
      expect(
        result.styleMarks.map((mark) => [mark.style, doc.sliceString(mark.from, mark.to)]),
      ).toEqual([['comment', source.includes('first') ? 'first\nsecond' : 'comment']]);
      expect(result.inlineWidgets).toEqual([]);
    },
  );

  it.each(['<!---->\n\nend', '<!--open\nend', 'A <!----> Z\n\nend'])(
    'retains empty or unclosed comment source: %j',
    (source) => {
      expect(input(source).result.styleMarks).toEqual([]);
      expect(input(source).result.hiddenRanges).toEqual([]);
    },
  );

  it('treats comment body as inert annotation, not Markdown, tags or entities', () => {
    const { doc, result } = input('A <!--**raw** <img src=x> &amp;--> Z\n\nend');
    expect(result.styleMarks).toHaveLength(1);
    expect(doc.sliceString(result.styleMarks[0]!.from, result.styleMarks[0]!.to)).toBe(
      '**raw** <img src=x> &amp;',
    );
    expect(result.inlineWidgets).toEqual([]);
  });

  it('keeps inline and fenced code opaque and handles a literal escaped opening tag', () => {
    const source = '`&amp; <u>x</u> <!--comment-->`\n\n```\n&amp; <br>\n```\n\nend';
    expect(input(source).result.styleMarks.map((mark) => mark.style)).toEqual(['code']);
    expect(input(source).result.inlineWidgets).toEqual([]);
    const escaped = input('A \\<u>x</u> Z\n\nend').result;
    expect(escaped.styleMarks).toEqual([]);
    expect(escaped.hiddenRanges).toEqual([{ from: 2, to: 3, kind: 'escape' }]);
  });

  it('retains missing reference brackets while projecting valid nested HTML and entities', () => {
    const { result } = input('A [<u>&amp;</u>][missing] Z\n\nend');
    expect(result.styleMarks.map((mark) => mark.style)).toEqual(['underline']);
    expect(result.hiddenRanges).toEqual([
      { from: 3, to: 6, kind: 'underline' },
      { from: 11, to: 15, kind: 'underline' },
    ]);
    expect(result.inlineWidgets.map((widget) => widget.text)).toEqual(['&']);
  });

  it.each([
    '<u>**甲😀** &amp;</u>',
    '**<u>甲😀</u> &amp;**',
    '<u>**a</u>b**',
    '<u><mark>x</mark></u>',
    '<!--comment-->',
    '&amp;',
    '<br>',
  ])('exposes complete active overlap groups for %s and invalidates selection reuse', (text) => {
    const source = 'A ' + text + ' Z\n\nend';
    const { doc, tree, selection, result } = input(source);
    const spans = inlineSemanticSpans(doc, tree.topNode);
    expect(spans.length).toBeGreaterThan(0);
    for (const point of [2, 3, 2 + text.length]) {
      const active = EditorSelection.single(point);
      const next = renderDecisions(doc, tree, active, { sourceMode: false });
      expect(next.hiddenRanges).toEqual([]);
      expect(next.styleMarks).toEqual([]);
      expect(next.inlineWidgets).toEqual([]);
      expect(
        selectionPresentationUnchanged(doc, tree, selection, active, { sourceMode: false }),
      ).toBe(false);
    }
    expect(result.hiddenRanges.length + result.inlineWidgets.length).toBeGreaterThan(0);
  });

  it('renders one source projection in root text, heading, quote, list and table', () => {
    const text = '<u>甲😀</u> &amp; <kbd>K</kbd><br>after';
    for (const prefix of ['# ', '> ', '- ']) {
      const source = prefix + text + '\n\nend';
      const block = input(source).result.blockWidgets[0]!;
      expect(block.lines[0]!.runs.map((run) => run.text).join('')).toBe('甲😀 & K\nafter');
      expect(block.lines[0]!.runs.some((run) => run.styles.includes('underline'))).toBe(true);
    }
    const table = input('| A | B |\n| - | - |\n| ' + text + ' | other |\n\nend').result
      .blockWidgets[0]!.table!;
    expect(table.rows[1]!.cells[0]!.runs.map((run) => run.text).join('')).toBe('甲😀 & K\nafter');
  });

  it('merges source line fragments hidden by a multiline tag without duplicating visible text', () => {
    const { result } = input('- before<br\n  title="x">after &amp;\n\nend');
    const block = result.blockWidgets[0]!;
    expect(block.lines).toHaveLength(1);
    expect(block.lines[0]!.runs.map((run) => run.text).join('')).toBe('before\nafter &');
    const breaks = block.lines[0]!.runs.filter((run) => run.atomic && run.text === '\n');
    expect(breaks).toHaveLength(1);
  });

  it('does not duplicate another row entity when building a multi-line list payload', () => {
    const { result } = input('- first &amp;\n  second &#65;\n\nend');
    expect(
      result.blockWidgets[0]!.lines.map((line) => line.runs.map((run) => run.text).join('')),
    ).toEqual(['first &', 'second A']);
  });

  it('places layout-changing replacements in the direct field without dropping coincident styles', () => {
    const source = 'A <u>&#10;</u><br> Z\n\nend';
    const state = stateFor(source);
    const preview = state.field(previewState);
    expect(preview.decisions.inlineWidgets).toHaveLength(2);
    expect(preview.layoutDecorations.size).toBe(2);
    const classes: unknown[] = [];
    inlineDecorationsForView(state, [{ from: 0, to: source.length }]).between(
      0,
      source.length,
      (_from, _to, value) => {
        classes.push(value.spec.class);
      },
    );
    expect(classes).toContain('cm-md-underline');
  });

  it.each([
    ['<u>&amp;</u>', 'underline'],
    ['<u>text &amp;</u>', 'underline'],
    ['<u>&amp; text</u>', 'underline'],
    ['<sup>&amp;</sup>', 'superscript'],
    ['<sub>&amp;</sub>', 'subscript'],
    ['<kbd>&amp;</kbd>', 'keyboard'],
    ['**&amp;**', 'strong'],
    ['<u>&#10;</u>', 'underline'],
  ])('keeps replacement widgets within coincident style endpoints: %s', (markup, style) => {
    const source = `A ${markup}\n\nend`;
    const state = stateFor(source);
    const preview = state.field(previewState);
    const inherited: string[][] = [];
    RangeSet.spans(
      [
        preview.layoutDecorations,
        inlineDecorationsForView(state, [{ from: 0, to: source.length }]),
      ],
      0,
      source.length,
      {
        span() {},
        point(_from, _to, value, active) {
          if (value.spec.widget && !value.spec.block)
            inherited.push(active.map((mark) => String(mark.spec.class)));
        },
      },
    );
    expect(inherited).toHaveLength(1);
    expect(inherited[0]).toContain(`cm-md-${style}`);
  });

  it('maps inline widgets through relocation and touched frozen edits, then reconciles their meaning', () => {
    const source = 'A &amp; <br> Z\n\nend';
    let state = stateFor(source);
    const original = state.field(previewState).decisions.inlineWidgets;
    state = state.update({
      changes: { from: 0, insert: 'prefix ' },
      selection: { anchor: source.length + 7 },
    }).state;
    expect(state.field(previewState).decisions.inlineWidgets.map((widget) => widget.from)).toEqual(
      original.map((widget) => widget.from + 7),
    );
    expect(state.field(previewState).decisions.inlineWidgets.map((widget) => widget.key)).toEqual(
      original.map((widget) => widget.key),
    );
    state = state.update({ effects: setPreviewComposing.of(true) }).state;
    state = state.update({ changes: { from: 11, insert: 'x' } }).state;
    const frozen = state.field(previewState).decisions.inlineWidgets;
    expect(frozen[0]!.text).toBe('&');
    expect(frozen[0]!.to - frozen[0]!.from).toBe(6);
    state = state.update({
      effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)],
    }).state;
    expect(state.field(previewState).decisions).toEqual(fresh(state));
    expect(state.field(previewState).decisions.inlineWidgets.map((widget) => widget.kind)).toEqual([
      'break',
    ]);
  });

  it('maps every touched frozen table row, cell and atomic run before final reconciliation', () => {
    const source = '| A | B |\n| - | - |\n| &amp; | x |\n\nend';
    let state = stateFor(source).update({ effects: setPreviewComposing.of(true) }).state;
    const before = state.field(previewState).decisions.blockWidgets[0]!.table!.rows[1]!.cells[0]!;
    state = state.update({ changes: { from: before.from + 2, insert: 'x' } }).state;
    const after = state.field(previewState).decisions.blockWidgets[0]!.table!.rows[1]!.cells[0]!;
    expect(after.to).toBe(before.to + 1);
    expect(after.runs[0]!.to).toBe(before.runs[0]!.to + 1);
    expect(after.runs[0]!.text).toBe('&');
    state = state.update({
      effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)],
    }).state;
    expect(state.field(previewState).decisions).toEqual(fresh(state));
  });

  it('preserves raw source and selection through both modes without reparsing via Text.toString', () => {
    const source = 'A <u>甲😀 &amp;</u> <!--comment--><br> Z\n\nend';
    let state = stateFor(source);
    const selection = state.selection.toJSON();
    const serialize = vi.spyOn(state.doc, 'toString').mockImplementation(() => {
      throw new Error('Do not serialize immutable Text');
    });
    try {
      state = state.update({ effects: setSourceMode.of(true) }).state;
      expect(state.field(previewState).decisions).toEqual({
        hiddenRanges: [],
        styleMarks: [],
        blockWidgets: [],
        inlineWidgets: [],
      });
      state = state.update({ effects: setSourceMode.of(false) }).state;
      expect(state.selection.toJSON()).toEqual(selection);
      expect(state.doc.sliceString(0)).toBe(source);
    } finally {
      serialize.mockRestore();
    }
  });

  it('matches fresh complete decisions through 200 deterministic mixed HTML/entity/comment boundary edits', () => {
    let state = stateFor('A <u>**text** &amp;</u> <!--note--><br> Z\n\n'.repeat(10) + 'end');
    let random = 41;
    for (let index = 0; index < 200; index++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const from = random % (state.doc.length + 1);
      const to = Math.min(state.doc.length, from + (index % 3 === 0 ? 1 : 0));
      const insert = ['<', '>', '&', ';', '-', '\n', '😀', ' ', '/', '*'][index % 10]!;
      state = state.update({ changes: { from, to, insert } }).state;
      expect(state.field(previewState).decisions, `HTML increment ${index}`).toEqual(fresh(state));
    }
    expect(syntaxTree(state).length).toBe(state.doc.length);
  });
  it('matches fresh decisions through normalized-code boundary, container and Unicode edits', () => {
    let state = stateFor(
      'A ` x\ny ` Z\n\n> code ` a\n>   b ` after\n\n- code `x\n    y` tail\n\nend',
    );
    let random = 73;
    for (let i = 0; i < 200; i++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const from = random % (state.doc.length + 1),
        to = Math.min(state.doc.length, from + (i % 4 === 0 ? 1 : 0));
      const insert = ['`', ' ', '\n', '😀', '>', '\t', 'x', '\\', '|'][i % 9]!;
      state = state.update({ changes: { from, to, insert } }).state;
      expect(state.field(previewState).decisions, `code increment ${i}`).toEqual(fresh(state));
    }
  });
});
