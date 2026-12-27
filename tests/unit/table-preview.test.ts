import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, Text } from '@codemirror/state';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import {
  renderDecisions,
  selectionPresentationUnchanged,
} from '../../src/renderer/editor/live-preview/decisions';
import {
  livePreview,
  previewState,
  setPreviewComposing,
  reconcilePreview,
} from '../../src/renderer/editor/live-preview/runtime';
import {
  clipboardTableMarkdown,
  type ClipboardTable,
} from '../../src/renderer/editor/table-clipboard';

const simple = '| A | B |\n| - | - |\n| x | y |';
function decide(
  source: string,
  ranges: Array<[number, number]> = [[source.length, source.length]],
  reveal = true,
) {
  const doc = Text.of(source.split('\n'));
  const tree = createMarkdownSupport().language.parser.parse(source);
  const selection = EditorSelection.create(ranges.map(([a, h]) => EditorSelection.range(a, h)));
  return {
    doc,
    tree,
    selection,
    result: renderDecisions(doc, tree, selection, {
      sourceMode: false,
      revealFocusedBlocks: reveal,
    }),
  };
}

describe('table preview decisions and immutable mapping', () => {
  it.each([
    '\\|',
    '\\\\|',
    '**bold** [link](javascript:bad) ![image](https://invalid.test)',
    ':smile: https://example.test www.example.test foo@example.test',
    '`code` ~$math$^=x=',
    ' leading and trailing ',
    'tab\tinside',
    'A\n\nB\n',
    '<br> &amp; &#32; 😀',
  ])('round trips literal clipboard cell text to safe preview: %j', (text) => {
    const data: ClipboardTable = {
      rows: [
        ['A', 'B'],
        [text, 'other'],
      ],
      alignments: [null, null],
    };
    const source = clipboardTableMarkdown(data) + '\n\nend';
    const { result } = decide(source);
    const runs = result.blockWidgets[0]!.table!.rows[1]!.cells[0]!.runs;
    expect(runs.map((run) => run.text).join('')).toBe(text);
    expect(runs.flatMap((run) => run.styles)).toEqual([]);
  });
  it('decodes entity nodes and controlled br tokens with atomic source ranges, preserving code and escaped literals', () => {
    const source =
      '| A | B |\n| - | - |\n| &amp; &#x1F600; &lt;br&gt;<br>next | `&amp; <br>` \\*literal\\* |\n\nend';
    const { result, doc } = decide(source);
    const cells = result.blockWidgets[0]!.table!.rows[1]!.cells;
    expect(cells[0]!.runs.map((run) => run.text).join('')).toBe('& 😀 <br>\nnext');
    expect(cells[1]!.runs.map((run) => run.text).join('')).toBe('&amp; <br> *literal*');
    const atomic = cells[0]!.runs.filter((run) => run.atomic);
    expect(atomic.map((run) => [doc.sliceString(run.from, run.to), run.text])).toEqual([
      ['&amp;', '&'],
      ['&#x1F600;', '😀'],
      ['&lt;', '<'],
      ['&gt;', '>'],
      ['<br>', '\n'],
    ]);
    expect(cells[1]!.runs.filter((run) => run.atomic)).toEqual([]);
  });
  it('describes exactly one complete table and maps every content cell to original UTF-16', () => {
    const source = simple + '\n\nend';
    const { result, doc } = decide(source);
    expect(result.hiddenRanges).toEqual([]);
    expect(result.styleMarks).toEqual([]);
    expect(result.blockWidgets).toHaveLength(1);
    const block = result.blockWidgets[0]!;
    expect([block.kind, block.from, block.to]).toEqual(['table', 0, 29]);
    expect(block.table?.rows.map((row) => row.cells.map((cell) => [cell.from, cell.to]))).toEqual([
      [
        [2, 3],
        [6, 7],
      ],
      [
        [22, 23],
        [26, 27],
      ],
    ]);
    expect(block.table?.rows.map((row) => row.header)).toEqual([true, false]);
    expect(doc.toString()).toBe(source);
  });

  it.each([0, 1, 2, 9, 10, 14, 20, 29])(
    'reveals the whole source at focused offset %i',
    (position) => {
      const { result } = decide(simple + '\n\nend', [[position, position]]);
      expect(result.blockWidgets).toEqual([]);
    },
  );

  it('always reveals tables even when the simple-block focus preference is off', () => {
    expect(decide(simple + '\n\nend', [[22, 22]], false).result.blockWidgets).toEqual([]);
  });

  it('expands intersecting reverse or secondary selections, but not a range only touching its end', () => {
    const source = simple + '\n\nend';
    expect(decide(source, [[32, 22]]).result.blockWidgets).toEqual([]);
    expect(
      decide(source, [
        [source.length, source.length],
        [2, 2],
      ]).result.blockWidgets,
    ).toEqual([]);
    expect(decide(source, [[29, source.length]]).result.blockWidgets).toHaveLength(1);
  });

  it('keeps missing and surplus cell source while projecting exactly the header columns', () => {
    const source = 'A | B\n- | -\nx\ny | z | discarded from preview\n\nend';
    const { result, doc } = decide(source);
    const rows = result.blockWidgets[0]!.table!.rows;
    expect(rows.map((row) => row.cells.length)).toEqual([2, 2, 2]);
    expect(rows[1]!.cells[1]).toMatchObject({ missing: true, runs: [] });
    expect(rows[2]!.cells.map((cell) => cell.runs.map((run) => run.text).join(''))).toEqual([
      'y',
      'z',
    ]);
    expect(doc.toString()).toBe(source);
  });

  it('supports an all-empty table without removing the editable unit', () => {
    const { result } = decide('| | |\n| - | - |\n| | |\n\nend');
    expect(result.blockWidgets).toHaveLength(1);
    expect(
      result.blockWidgets[0]!.table!.rows.every((row) =>
        row.cells.every((cell) => !cell.runs.length),
      ),
    ).toBe(true);
  });

  it('renders styles, links and pipe escapes inside ordinary and code cell content', () => {
    const source =
      '| **粗体** | `x\\|y` |\n| - | - |\n| [链接](https://example.invalid) | a\\|b |\n\nend';
    const rows = decide(source).result.blockWidgets[0]!.table!.rows;
    expect(rows[0]!.cells[0]!.runs).toEqual([{ from: 4, to: 6, text: '粗体', styles: ['strong'] }]);
    expect(rows[0]!.cells[1]!.runs.map((run) => run.text).join('')).toBe('x|y');
    expect(rows[0]!.cells[1]!.runs.every((run) => run.styles.includes('code'))).toBe(true);
    expect(rows[1]!.cells[0]!.runs[0]).toMatchObject({
      text: '链接',
      href: 'https://example.invalid',
      styles: ['link'],
    });
    expect(rows[1]!.cells[1]!.runs.map((run) => run.text).join('')).toBe('a|b');
  });

  it('changes identity on a same-length alignment edit and preserves identity across outside insertion', () => {
    const source = '| A | B |\n| :- | -: |\n| x | y |\n\nend';
    const a = decide(source).result.blockWidgets[0]!;
    const b = decide(source.replace('| :- | -: |', '| -: | :- |')).result.blockWidgets[0]!;
    expect(a.table?.alignments).toEqual(['left', 'right']);
    expect(b.table?.alignments).toEqual(['right', 'left']);
    expect(a.key).not.toBe(b.key);
    const c = decide('prefix\n\n' + source).result.blockWidgets[0]!;
    expect(c.key).toBe(a.key);
    expect(c.table!.rows[0]!.cells[0]!.from - a.table!.rows[0]!.cells[0]!.from).toBe(8);
  });

  it.each([
    '- item\n\n  A | B\n  - | -\n  x | y\n\n  after\n\nend',
    '- A | B\n  - | -\n  x | y\n\nend',
  ])('segments an ancestor list around %s without overlapping replacements', (source) => {
    const { result } = decide(source);
    expect(result.blockWidgets.filter((block) => block.kind === 'table')).toHaveLength(1);
    for (let i = 1; i < result.blockWidgets.length; i++)
      expect(result.blockWidgets[i]!.from).toBeGreaterThanOrEqual(result.blockWidgets[i - 1]!.to);
    const active = decide(source, [[2, 2]]).result;
    expect(active.blockWidgets).toEqual([]);
  });

  it('preserves first-line list markers and quote depth as semantic payload', () => {
    const list = decide('- A | B\n  - | -\n  x | y\n\nend').result.blockWidgets[0]!;
    expect(list.table).toMatchObject({ markers: ['-'], depth: 1, quoteDepth: 0 });
    const quote = decide('> A | B\n> - | -\n> x | y\n\nend').result.blockWidgets[0]!;
    expect(quote.table).toMatchObject({ markers: [], depth: 1, quoteDepth: 1 });
    expect(quote.table!.rows[0]!.cells[0]).toMatchObject({ from: 2, to: 3 });
  });

  it('keeps incomplete tree suffixes source and obeys source-mode/range queries', () => {
    const source = simple + '\n| more | rows |\n\nend';
    const { doc, tree, selection } = decide(source);
    const partial = createMarkdownSupport().language.parser.parse(simple);
    expect(renderDecisions(doc, partial, selection, { sourceMode: false }).blockWidgets).toEqual(
      [],
    );
    expect(renderDecisions(doc, tree, selection, { sourceMode: true }).blockWidgets).toEqual([]);
    expect(
      renderDecisions(doc, tree, selection, {
        sourceMode: false,
        scanRanges: [{ from: source.length - 2, to: source.length }],
      }).blockWidgets,
    ).toEqual([]);
  });

  it('does not reuse an inactive table when selection enters its source', () => {
    const source = simple + '\n\nend';
    const { doc, tree, selection } = decide(source);
    expect(
      selectionPresentationUnchanged(doc, tree, selection, EditorSelection.single(22), {
        sourceMode: false,
        revealFocusedBlocks: false,
      }),
    ).toBe(false);
  });

  it('maps the full payload through RangeSet relocation and freezes it during composition', () => {
    const source = 'before\n\n' + simple + '\n\nend';
    let state = EditorState.create({
      doc: source,
      selection: { anchor: source.length },
      extensions: [createMarkdownSupport(), livePreview()],
    });
    const previous = state
      .field(previewState)
      .decisions.blockWidgets.find((block) => block.kind === 'table')!;
    state = state.update({
      changes: { from: 0, insert: 'more\n' },
      selection: { anchor: source.length + 5 },
    }).state;
    const shifted = state
      .field(previewState)
      .decisions.blockWidgets.find((block) => block.kind === 'table')!;
    expect(shifted.key).toBe(previous.key);
    expect(shifted.from - previous.from).toBe(5);
    expect(
      shifted.table!.rows[1]!.cells[1]!.runs[0]!.from -
        previous.table!.rows[1]!.cells[1]!.runs[0]!.from,
    ).toBe(5);
    state = state.update({ effects: setPreviewComposing.of(true) }).state;
    const frozen = state.field(previewState).decorations;
    state = state.update({ selection: { anchor: shifted.table!.rows[1]!.cells[1]!.from } }).state;
    expect(state.field(previewState).decorations).toBe(frozen);
    state = state.update({
      effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)],
    }).state;
    expect(
      state.field(previewState).decisions.blockWidgets.some((block) => block.kind === 'table'),
    ).toBe(false);
  });
});
