import { describe, expect, it, vi } from 'vitest';
import { EditorSelection, Text } from '@codemirror/state';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { affectedUnits, renderDecisions } from '../../src/renderer/editor/live-preview/decisions';
import type {
  InlineStyle,
  RenderConfig,
  RenderDecisions,
} from '../../src/renderer/editor/live-preview/types';

type Hidden = [from: number, to: number, kind: string];
type Mark = [from: number, to: number, style: InlineStyle, href?: string];
type Block = [from: number, to: number, kind: string];

interface Fixture {
  id: string;
  input: string;
  ranges?: Array<[anchor: number, head: number]>;
  config?: Partial<RenderConfig>;
  hidden?: Hidden[];
  marks?: Mark[];
  blocks?: Block[];
}

// These are hand-authored source offsets, not ranges obtained from the parser or
// from renderDecisions. Only the input cursor/selection notation is decoded.
function decode(input: string): { source: string; selection: EditorSelection } {
  let source = '';
  let anchor: number | undefined;
  const ranges = [];
  for (const character of input) {
    if (character === '¦') ranges.push(EditorSelection.cursor(source.length));
    else if (character === '⟦') anchor = source.length;
    else if (character === '⟧') {
      if (anchor === undefined) throw new Error('Missing opening selection marker');
      ranges.push(EditorSelection.range(anchor, source.length));
      anchor = undefined;
    } else source += character;
  }
  if (anchor !== undefined || !ranges.length) throw new Error('Invalid fixture markers');
  return { source, selection: EditorSelection.create(ranges) };
}

function normalized(decisions: RenderDecisions) {
  const order = (a: readonly unknown[], b: readonly unknown[]) =>
    Number(a[0]) - Number(b[0]) ||
    Number(a[1]) - Number(b[1]) ||
    String(a[2]).localeCompare(String(b[2]));
  return {
    hidden: decisions.hiddenRanges.map(({ from, to, kind }) => [from, to, kind]).sort(order),
    marks: decisions.styleMarks
      .map(({ from, to, style, href }) =>
        href === undefined ? [from, to, style] : [from, to, style, href],
      )
      .sort(order),
    blocks: decisions.blockWidgets.map(({ from, to, kind }) => [from, to, kind]).sort(order),
  };
}

function decide(fixture: Fixture) {
  const decoded = decode(fixture.input);
  const selection = fixture.ranges
    ? EditorSelection.create(fixture.ranges.map(([a, h]) => EditorSelection.range(a, h)))
    : decoded.selection;
  const doc = Text.of(decoded.source.split('\n'));
  const tree = markdownLanguage.parser.parse(decoded.source);
  const before = selection.toJSON();
  const decisions = renderDecisions(doc, tree, selection, {
    sourceMode: false,
    ...fixture.config,
  });
  expect(doc.toString()).toBe(decoded.source);
  expect(selection.toJSON()).toEqual(before);
  expect(decisions.inlineWidgets).toEqual([]);
  for (const range of [...decisions.hiddenRanges, ...decisions.blockWidgets]) {
    expect(range.from).toBeGreaterThanOrEqual(0);
    expect(range.to).toBeGreaterThan(range.from);
    expect(range.to).toBeLessThanOrEqual(doc.length);
  }
  const replacements = [...decisions.hiddenRanges, ...decisions.blockWidgets].sort(
    (a, b) => a.from - b.from || a.to - b.to,
  );
  for (let i = 1; i < replacements.length; i += 1) {
    expect(replacements[i]!.from).toBeGreaterThanOrEqual(replacements[i - 1]!.to);
  }
  return { decisions, source: decoded.source, selection };
}

const fixtures: Fixture[] = [
  {
    id: '01 inactive strong hides both literal delimiter ranges',
    input: '**粗体** 后¦',
    hidden: [
      [0, 2, 'strong'],
      [4, 6, 'strong'],
    ],
    marks: [[2, 4, 'strong']],
  },
  { id: '02 cursor inside strong reveals source', input: '**粗¦体**' },
  { id: '03 cursor at strong from reveals source', input: '¦**粗体**' },
  { id: '04 cursor at strong to reveals source', input: '**粗体**¦' },
  { id: '05 empty delimiter stays editable', input: '**¦' },
  { id: '06 unclosed strong stays source', input: '**内容¦' },
  {
    id: '07 inactive emphasis',
    input: '*斜体* 后¦',
    hidden: [
      [0, 1, 'emphasis'],
      [3, 4, 'emphasis'],
    ],
    marks: [[1, 3, 'emphasis']],
  },
  { id: '08 active emphasis', input: '*斜¦体*' },
  {
    id: '09 nested emphasis and strong have disjoint replacements',
    input: '***嵌套*** 后¦',
    hidden: [
      [0, 1, 'emphasis'],
      [1, 3, 'strong'],
      [5, 7, 'strong'],
      [7, 8, 'emphasis'],
    ],
    marks: [
      [1, 7, 'emphasis'],
      [3, 5, 'strong'],
    ],
  },
  { id: '10 nested cursor reveals all inline ancestors', input: '***嵌¦套***' },
  {
    id: '11 inactive inline code',
    input: '`x` 后¦',
    hidden: [
      [0, 1, 'code'],
      [2, 3, 'code'],
    ],
    marks: [[1, 2, 'code']],
  },
  { id: '12 active inline code', input: '`x¦`' },
  {
    id: '13 inline code excludes internal Markdown',
    input: '`**x**` 后¦',
    hidden: [
      [0, 1, 'code'],
      [6, 7, 'code'],
    ],
    marks: [[1, 6, 'code']],
  },
  {
    id: '14 double backticks enclose a single backtick',
    input: '``a`b`` 后¦',
    hidden: [
      [0, 2, 'code'],
      [5, 7, 'code'],
    ],
    marks: [[2, 5, 'code']],
  },
  {
    id: '15 inactive GFM strike',
    input: '~~删线~~ 后¦',
    hidden: [
      [0, 2, 'strike'],
      [4, 6, 'strike'],
    ],
    marks: [[2, 4, 'strike']],
  },
  { id: '16 active strike', input: '~~删¦线~~' },
  {
    id: '17 inline link label and hidden destination',
    input: '[名称](https://example.com) 后¦',
    hidden: [
      [0, 1, 'link'],
      [3, 25, 'link'],
    ],
    marks: [[1, 3, 'link', 'https://example.com']],
  },
  { id: '18 cursor in link label reveals whole link', input: '[名¦称](https://example.com)' },
  { id: '19 cursor in URL reveals whole link', input: '[名称](https://exa¦mple.com)' },
  { id: '20 unclosed link is source', input: '[名称](url 后¦' },
  {
    id: '21 escaped stars do not produce emphasis (M2 projects the escape marks)',
    input: '\\*非斜体\\* 后¦',
    hidden: [
      [0, 1, 'escape'],
      [5, 6, 'escape'],
    ],
  },
  { id: '22 trailing empty stars do not generate empty replacements', input: '文本** ¦' },
  {
    id: '23 ATX heading excludes following blank lines',
    input: '# 标题\n\n后¦',
    blocks: [[0, 4, 'heading']],
  },
  { id: '24 focused ATX heading is complete source', input: '# 标¦题' },
  {
    id: '25 Setext heading is one whole two-line unit',
    input: '标题\n===\n\n后¦',
    blocks: [[0, 6, 'heading']],
  },
  { id: '26 focused Setext heading includes its underline', input: '标题¦\n===' },
  {
    id: '27 inactive quote paragraph includes its prefix',
    input: '> 引用\n\n后¦',
    blocks: [[0, 4, 'quote']],
  },
  { id: '28 active quote paragraph is source', input: '> 引¦用' },
  {
    id: '29 adjacent list items are independent units',
    input: '- 项甲\n- 项乙\n\n后¦',
    blocks: [
      [0, 4, 'list-item'],
      [5, 9, 'list-item'],
    ],
  },
  {
    id: '30 only the active list item reveals',
    input: '- 项甲\n- 项¦乙',
    blocks: [[0, 4, 'list-item']],
  },
  {
    id: '31 ordered items retain full original positions',
    input: '1. 项甲\n2. 项乙\n\n后¦',
    blocks: [
      [0, 5, 'list-item'],
      [6, 11, 'list-item'],
    ],
  },
  {
    id: '32 nested child reveals the containing top-level subtree',
    input: '- 父甲\n  - 子¦项\n- 父乙\n\n后',
    blocks: [[12, 16, 'list-item']],
  },
  { id: '33 ordinary language fence is always source', input: '```js\nconst x = 1;\n```\n\n后¦' },
  {
    id: '34a root fence does not render internal headings or strong',
    input: '```js\n# **x**\n```\n\n后¦',
  },
  {
    id: '34b list ancestor cannot replace its ordinary code fence',
    input: '- ```js\n  # **x**\n  ```\n\n后¦',
  },
  {
    id: '34c quote ancestor cannot replace its ordinary code fence',
    input: '> ```js\n> # **x**\n> ```\n\n后¦',
  },
  {
    id: '35 thematic break is a single source line',
    input: '前\n\n---\n\n后¦',
    blocks: [[3, 6, 'hr']],
  },
  { id: '36 nonempty selection intersecting a delimiter reveals syntax', input: '**甲⟦乙** 丙⟧' },
  { id: '37 every cursor participates, not only main', input: '**甲¦** 和 *乙¦*' },
  {
    id: '38 reverse selection produces the same decision',
    input: '**甲乙** 后¦',
    ranges: [[4, 2]],
  },
  {
    id: '39 source mode suppresses all mixed decorations',
    input: '# 标题\n\n**粗体** 和 `x`\n\n后¦',
    config: { sourceMode: true },
  },
  {
    id: '40a emoji offsets use UTF-16',
    input: '**甲😀乙** 后¦',
    hidden: [
      [0, 2, 'strong'],
      [6, 8, 'strong'],
    ],
    marks: [[2, 6, 'strong']],
  },
  { id: '40b cursor immediately before surrogate pair reveals syntax', input: '**甲¦😀乙** 后' },
  {
    id: '40c cursor inside surrogate pair never splits hidden text',
    input: '**甲😀乙** 后¦',
    ranges: [[4, 4]],
  },
  { id: '40d cursor after surrogate pair reveals syntax', input: '**甲😀¦乙** 后' },
  {
    id: '59a unparsed suffix has no hidden ranges',
    input: '**甲**\n¦\n**乙**',
    config: { parsedTo: 7 },
    hidden: [
      [0, 2, 'strong'],
      [3, 5, 'strong'],
    ],
    marks: [[2, 3, 'strong']],
  },
  {
    id: '59b a partially parsed inline node stays whole source',
    input: '**甲** 后¦',
    config: { parsedTo: 3 },
  },
  {
    id: '59c a partially parsed structural unit stays whole source',
    input: '标题\n===\n\n后¦',
    config: { parsedTo: 4 },
  },
  {
    id: '59d zero parse coverage is all source',
    input: '# 标题\n\n**粗体** 后¦',
    config: { parsedTo: 0 },
  },
  {
    id: 'boundary heading line end belongs to the preceding line',
    input: '# A¦\n# B\n\nZ',
    blocks: [[4, 7, 'heading']],
  },
  {
    id: 'boundary position after newline belongs to the next line',
    input: '# A\n¦# B\n\nZ',
    blocks: [[0, 3, 'heading']],
  },
  {
    id: 'boundary file end belongs to its final heading line',
    input: '# A\n# B¦',
    blocks: [[0, 3, 'heading']],
  },
  {
    id: 'range touching strong to is not an intersection',
    input: '**甲**⟦ 后⟧',
    hidden: [
      [0, 2, 'strong'],
      [3, 5, 'strong'],
    ],
    marks: [[2, 3, 'strong']],
  },
  {
    id: 'range touching strong from is not an intersection',
    input: '⟦前 ⟧**甲**',
    hidden: [
      [2, 4, 'strong'],
      [5, 7, 'strong'],
    ],
    marks: [[4, 5, 'strong']],
  },
  {
    id: 'cross-block range expands exactly intersected headings',
    input: '# A\n# B\n# C\n\nZ¦',
    ranges: [[2, 6]],
    blocks: [[8, 11, 'heading']],
  },
  {
    id: 'quote paragraphs are separate editing units',
    input: '> 甲\n>\n> 乙¦',
    blocks: [[0, 3, 'quote']],
  },
];

describe('M1 renderDecisions independent range fixtures (design 01–40 and 59)', () => {
  for (const fixture of fixtures) {
    it(fixture.id, () => {
      const { decisions } = decide(fixture);
      expect(normalized(decisions)).toEqual({
        hidden: fixture.hidden ?? [],
        marks: fixture.marks ?? [],
        blocks: fixture.blocks ?? [],
      });
    });
  }

  it('preserves reverse selection anchor/head and main-index identity', () => {
    const { selection } = decide({
      id: 'reverse',
      input: '**甲乙** 和 *丙* 后¦',
      ranges: [
        [4, 2],
        [11, 11],
      ],
    });
    expect(selection.ranges.map(({ anchor, head }) => [anchor, head])).toEqual([
      [4, 2],
      [11, 11],
    ]);
    expect(selection.mainIndex).toBe(0);
  });

  it('produces deterministic descriptors and mapped source runs for heading text', () => {
    const fixture = { id: 'heading map', input: '## **标题**\n\n后¦' };
    const a = decide(fixture);
    const b = decide(fixture);
    expect(a.decisions).toEqual(b.decisions);
    expect(normalized(a.decisions)).toEqual({ hidden: [], marks: [], blocks: [[0, 9, 'heading']] });
    const heading = a.decisions.blockWidgets[0]!;
    expect(heading.level).toBe(2);
    expect(
      heading.lines
        .flatMap((line) => line.runs)
        .map((run) => ({
          from: run.from,
          to: run.to,
          text: run.text,
          styles: run.styles,
        })),
    ).toEqual([{ from: 5, to: 7, text: '标题', styles: ['strong'] }]);
  });

  it('ordered list descriptors retain explicit original starting numbers', () => {
    const { decisions } = decide({ id: 'ordered maps', input: '3. 甲\n4. 乙\n\n后¦' });
    expect(
      decisions.blockWidgets.map((block) => ({
        from: block.from,
        to: block.to,
        markers: block.lines.map((line) => line.marker),
      })),
    ).toEqual([
      { from: 0, to: 4, markers: ['3.'] },
      { from: 5, to: 9, markers: ['4.'] },
    ]);
  });

  it('a parser tree with only prefix coverage cannot justify hiding the suffix', () => {
    const doc = Text.of(['**甲**', '', '**乙**']);
    const tree = markdownLanguage.parser.parse('**甲**');
    const decisions = renderDecisions(doc, tree, EditorSelection.single(6), { sourceMode: false });
    expect(normalized(decisions)).toEqual({
      hidden: [
        [0, 2, 'strong'],
        [3, 5, 'strong'],
      ],
      marks: [[2, 3, 'strong']],
      blocks: [],
    });
  });

  it('segments one list item around all ordinary fence lines without hiding the fence', () => {
    const { decisions } = decide({
      id: 'segmented list',
      input: '- intro\n  ```js\n  # **x**\n  ```\n  tail\n- other\n\nend¦',
    });
    expect(normalized(decisions)).toEqual({
      hidden: [],
      marks: [],
      blocks: [
        [0, 7, 'list-item'],
        [32, 38, 'list-item'],
        [39, 46, 'list-item'],
      ],
    });
  });

  it('focus inside the protected fence reveals every segment of its parent item', () => {
    const { decisions } = decide({
      id: 'focused segmented list',
      input: '- intro\n  ```js\n  # **x¦**\n  ```\n  tail\n- other\n\nend',
    });
    expect(normalized(decisions)).toEqual({
      hidden: [],
      marks: [],
      blocks: [[39, 46, 'list-item']],
    });
  });

  it('quote paragraphs before and after an ordinary fence remain independent', () => {
    const { decisions } = decide({
      id: 'quote with fence',
      input: '> before\n>\n> ```js\n> # **x**\n> ```\n>\n> after\n\nend¦',
    });
    expect(normalized(decisions)).toEqual({
      hidden: [],
      marks: [],
      blocks: [
        [0, 8, 'quote'],
        [37, 44, 'quote'],
      ],
    });
  });

  it('nested list source maps retain source coordinates, markers, and depth', () => {
    const { decisions } = decide({ id: 'nested maps', input: '- A\n  - **B**\n- C\n\nend¦' });
    expect(normalized(decisions)).toEqual({
      hidden: [],
      marks: [],
      blocks: [
        [0, 13, 'list-item'],
        [14, 17, 'list-item'],
      ],
    });
    expect(decisions.blockWidgets[0]!.lines).toEqual([
      { from: 0, to: 3, depth: 1, marker: '-', runs: [{ from: 2, to: 3, text: 'A', styles: [] }] },
      {
        from: 4,
        to: 13,
        depth: 2,
        marker: '-',
        runs: [{ from: 10, to: 11, text: 'B', styles: ['strong'] }],
      },
    ]);
  });

  it('closing ATX header marks are excluded from visible mapped content', () => {
    const { decisions } = decide({ id: 'closing ATX', input: '# A ##\n\nend¦' });
    expect(normalized(decisions)).toEqual({ hidden: [], marks: [], blocks: [[0, 6, 'heading']] });
    expect(decisions.blockWidgets[0]!.lines).toEqual([
      { from: 0, to: 6, depth: 0, runs: [{ from: 2, to: 3, text: 'A', styles: [] }] },
    ]);
  });

  it('affectedUnits promotes nested child changes to their top-level item', () => {
    const text = '- A\n  - **B**\n- C\n\nend';
    const doc = Text.of(text.split('\n'));
    const tree = markdownLanguage.parser.parse(text);
    expect(affectedUnits(doc, tree, [{ from: 10, to: 11 }])).toEqual([{ from: 0, to: 13 }]);
    expect(affectedUnits(doc, tree, [{ from: 18, to: 18 }])).toEqual([{ from: 18, to: 18 }]);
    expect(affectedUnits(doc, tree, [])).toEqual([]);
  });

  it('affectedUnits preserves a caret at the exclusive end of another query', () => {
    const text = 'a\n# H';
    const doc = Text.of(text.split('\n'));
    const tree = markdownLanguage.parser.parse(text);
    expect(
      affectedUnits(doc, tree, [
        { from: 0, to: 2 },
        { from: 2, to: 2 },
      ]),
    ).toEqual([
      { from: 0, to: 1 },
      { from: 2, to: 5 },
    ]);
    expect(
      affectedUnits(doc, tree, [
        { from: 2, to: 2 },
        { from: 0, to: 2 },
      ]),
    ).toEqual([
      { from: 0, to: 1 },
      { from: 2, to: 5 },
    ]);
  });

  it('scanRanges returns only the requested complete editing unit', () => {
    const { decisions } = decide({
      id: 'restricted scan',
      input: '- A\n  - **B**\n- C\n\nend¦',
      config: { scanRanges: [{ from: 14, to: 17 }] },
    });
    expect(normalized(decisions)).toEqual({
      hidden: [],
      marks: [],
      blocks: [[14, 17, 'list-item']],
    });
  });

  it('100k source can be processed without serializing immutable Text', () => {
    const text = `${'plain\n\n'.repeat(14_285)}**甲**\n\n后`;
    const doc = Text.of(text.split('\n'));
    const tree = markdownLanguage.parser.parse(text);
    const serialize = vi.spyOn(doc, 'toString').mockImplementation(() => {
      throw new Error('Full Text serialization is forbidden in presentation decisions');
    });
    try {
      const decisions = renderDecisions(doc, tree, EditorSelection.single(text.length), {
        sourceMode: false,
      });
      expect(normalized(decisions)).toEqual({
        hidden: [
          [99_995, 99_997, 'strong'],
          [99_998, 100_000, 'strong'],
        ],
        marks: [[99_997, 99_998, 'strong']],
        blocks: [],
      });
      expect(serialize).not.toHaveBeenCalled();
    } finally {
      serialize.mockRestore();
    }
  });

  for (const [name, before, after] of [
    ['visible text', '# ABC', '# XYZ'],
    ['inline style', '# **A**', '# ~~A~~'],
    ['link destination', '# [A](https://example.com)', '# [A](https://example.org)'],
    ['heading level', '#  A', '## A'],
    ['relative source map', '# A  ##', ' # A ##'],
  ]) {
    it(`same-length changes to ${name} invalidate the widget key`, () => {
      expect(before!.length).toBe(after!.length);
      const a = decide({ id: 'before', input: `${before}\n\nend¦` }).decisions.blockWidgets[0]!;
      const b = decide({ id: 'after', input: `${after}\n\nend¦` }).decisions.blockWidgets[0]!;
      expect(a.key).not.toBe(b.key);
      if (name === 'relative source map') {
        expect(a.lines[0]!.runs).toEqual([{ from: 2, to: 3, text: 'A', styles: [] }]);
        expect(b.lines[0]!.runs).toEqual([{ from: 3, to: 4, text: 'A', styles: [] }]);
      }
    });
  }

  it('uniform insertion before an unchanged block preserves its widget identity', () => {
    const a = decide({ id: 'before insertion', input: '# **标题**\n\nend¦' }).decisions
      .blockWidgets[0]!;
    const b = decide({ id: 'after insertion', input: 'intro\n\n# **标题**\n\nend¦' }).decisions
      .blockWidgets[0]!;
    expect(a.from).toBe(0);
    expect(b.from).toBe(7);
    expect(a.key).toBe(b.key);
    expect(a.lines[0]!.runs[0]).toMatchObject({ from: 4, to: 6, text: '标题' });
    expect(b.lines[0]!.runs[0]).toMatchObject({ from: 11, to: 13, text: '标题' });
  });

  it('ATX headings nested in a list item retain heading semantics and exact source maps', () => {
    const { decisions } = decide({ id: 'list ATX', input: '- # 标题\n- 其他\n\n后¦' });
    expect(normalized(decisions)).toEqual({
      hidden: [],
      marks: [],
      blocks: [
        [0, 6, 'list-item'],
        [7, 11, 'list-item'],
      ],
    });
    expect(decisions.blockWidgets[0]!.lines).toEqual([
      {
        from: 0,
        to: 6,
        depth: 1,
        marker: '-',
        kind: 'heading',
        headingLevel: 1,
        runs: [{ from: 4, to: 6, text: '标题', styles: [] }],
      },
    ]);
  });

  it('Setext headings nested in a list omit the underline preview row', () => {
    const { decisions } = decide({ id: 'list Setext', input: '- 标题\n  ===\n- 其他\n\n后¦' });
    expect(normalized(decisions)).toEqual({
      hidden: [],
      marks: [],
      blocks: [
        [0, 10, 'list-item'],
        [11, 15, 'list-item'],
      ],
    });
    expect(decisions.blockWidgets[0]!.lines).toEqual([
      {
        from: 0,
        to: 4,
        depth: 1,
        marker: '-',
        kind: 'heading',
        headingLevel: 1,
        runs: [{ from: 2, to: 4, text: '标题', styles: [] }],
      },
    ]);
  });

  it('a quote nested in a list retains both container depth and quote depth', () => {
    const { decisions } = decide({ id: 'list quote', input: '- > 引用\n- 其他\n\n后¦' });
    expect(normalized(decisions)).toEqual({
      hidden: [],
      marks: [],
      blocks: [
        [0, 6, 'list-item'],
        [7, 11, 'list-item'],
      ],
    });
    expect(decisions.blockWidgets[0]!.lines).toEqual([
      {
        from: 0,
        to: 6,
        depth: 2,
        marker: '-',
        kind: 'quote',
        quoteDepth: 1,
        runs: [{ from: 4, to: 6, text: '引用', styles: [] }],
      },
    ]);
  });

  it('a thematic break inside a list item retains an actual hr descriptor', () => {
    const { decisions } = decide({ id: 'list hr', input: '- 前\n\n  ---\n- 乙\n\n尾¦' });
    expect(normalized(decisions)).toEqual({
      hidden: [],
      marks: [],
      blocks: [
        [0, 10, 'list-item'],
        [11, 14, 'list-item'],
      ],
    });
    expect(decisions.blockWidgets[0]!.lines).toEqual([
      { from: 0, to: 3, depth: 1, marker: '-', runs: [{ from: 2, to: 3, text: '前', styles: [] }] },
      { from: 4, to: 4, depth: 1, runs: [] },
      { from: 5, to: 10, depth: 1, kind: 'hr', runs: [] },
    ]);
  });

  it('a heading inside a quote retains heading and quote semantics together', () => {
    const { decisions } = decide({ id: 'quote heading', input: '> # 标题\n\n后¦' });
    expect(normalized(decisions)).toEqual({ hidden: [], marks: [], blocks: [[0, 6, 'heading']] });
    expect(decisions.blockWidgets[0]!.lines).toEqual([
      {
        from: 0,
        to: 6,
        depth: 1,
        kind: 'heading',
        headingLevel: 1,
        quoteDepth: 1,
        runs: [{ from: 4, to: 6, text: '标题', styles: [] }],
      },
    ]);
  });

  it('nested heading level changes invalidate equal-length list widget keys', () => {
    const a = decide({ id: 'nested h1', input: '- #  A\n\nend¦' }).decisions.blockWidgets[0]!;
    const b = decide({ id: 'nested h2', input: '- ## A\n\nend¦' }).decisions.blockWidgets[0]!;
    expect(a.lines[0]!.runs).toEqual([{ from: 5, to: 6, text: 'A', styles: [] }]);
    expect(b.lines[0]!.runs).toEqual(a.lines[0]!.runs);
    expect(a.lines[0]!.headingLevel).toBe(1);
    expect(b.lines[0]!.headingLevel).toBe(2);
    expect(a.key).not.toBe(b.key);
  });

  it('nested quote depth changes invalidate equal-length list widget keys', () => {
    const a = decide({ id: 'single quote', input: '- >  A\n\nend¦' }).decisions.blockWidgets[0]!;
    const b = decide({ id: 'double quote', input: '- >> A\n\nend¦' }).decisions.blockWidgets[0]!;
    expect(a.lines[0]!.runs).toEqual([{ from: 5, to: 6, text: 'A', styles: [] }]);
    expect(b.lines[0]!.runs).toEqual(a.lines[0]!.runs);
    expect(a.lines[0]!.quoteDepth).toBe(1);
    expect(b.lines[0]!.quoteDepth).toBe(2);
    expect(a.key).not.toBe(b.key);
  });
});
