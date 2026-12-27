import { describe, expect, it, vi } from 'vitest';
import { Text } from '@codemirror/state';
import { DocInput } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { MarkdownParser } from '@lezer/markdown';
import { TreeFragment, type PartialParse, type Tree } from '@lezer/common';
import {
  createMarkdownSupport,
  isFixedMarkdownGrammar,
} from '../../src/renderer/editor/markdown-parser';
import {
  cacheCompleteParses,
  completeParseCacheStats,
} from '../../src/renderer/editor/complete-parse-cache';
import { extendedInlineSyntax } from '../../src/shared/markdown/inline-syntax';
import { gfmShortDelimiterTable } from '../../src/renderer/editor/gfm-table-fix';

const oracle = () =>
  markdown({ base: markdownLanguage, extensions: [gfmShortDelimiterTable, extendedInlineSyntax] })
    .language.parser as MarkdownParser;
const enhanced = (limits: Parameters<typeof createMarkdownSupport>[2] = {}) =>
  createMarkdownSupport({}, {}, limits).language.parser as MarkdownParser;
const text = (source: string) => Text.of(source.split('\n'));
const input = (source: string) => new DocInput(text(source));
const fixture = '# 中文 😀\n\n' + 'plain **bold** paragraph.\n\n'.repeat(180);

describe('mixed-language load generation', () => {
  function setup() {
    let version: number | undefined = 0;
    const parser = markdown({ base: markdownLanguage }).language.parser as MarkdownParser;
    cacheCompleteParses(parser, true, { minCacheLength: 0 }, () => version);
    return {
      parser,
      set: (value: number | undefined) => {
        version = value;
      },
    };
  }
  it('invalidates an exact Text hit after another language is published', () => {
    const { parser, set } = setup(),
      first = parser.parse(input(fixture));
    expect(parser.parse(input(fixture))).toBe(first);
    set(1);
    const second = parser.parse(input(fixture));
    expect(second).not.toBe(first);
    expect(nodes(second)).toEqual(nodes(first));
    expect(parser.parse(input(fixture))).toBe(second);
    expect(completeParseCacheStats(parser)).toMatchObject({ hits: 2, entries: 1 });
  });
  it('does not store or reuse a tree while a language load is pending', () => {
    const { parser, set } = setup();
    set(undefined);
    const first = parser.parse(input(fixture));
    expect(parser.parse(input(fixture))).not.toBe(first);
    expect(completeParseCacheStats(parser)).toMatchObject({ hits: 0, entries: 0, bypasses: 2 });
    set(1);
    const ready = parser.parse(input(fixture));
    expect(parser.parse(input(fixture))).toBe(ready);
  });
  it('rechecks the version when advance would return a previously cached tree', () => {
    const { parser, set } = setup(),
      cached = parser.parse(input(fixture)),
      pending = parser.startParse(input(fixture));
    set(1);
    expect(finish(pending)).not.toBe(cached);
    expect(completeParseCacheStats(parser)).toMatchObject({ hits: 0 });
  });
  it('does not record a parse that crosses a language publication', () => {
    const { parser, set } = setup(),
      pending = parser.startParse(input(fixture));
    set(1);
    finish(pending);
    expect(completeParseCacheStats(parser)).toMatchObject({ entries: 0, hits: 0 });
    parser.parse(input(fixture));
    expect(completeParseCacheStats(parser)).toMatchObject({ entries: 1 });
  });
  it('delegates if an outstanding cache hit becomes unsafe because loading starts', () => {
    const { parser, set } = setup(),
      cached = parser.parse(input(fixture)),
      pending = parser.startParse(input(fixture));
    set(undefined);
    expect(finish(pending)).not.toBe(cached);
    expect(completeParseCacheStats(parser)).toMatchObject({ hits: 0 });
  });
});

function nodes(tree: Tree) {
  const result: Array<{ name: string; from: number; to: number }> = [];
  tree.iterate({
    enter: (node) => {
      result.push({ name: node.name, from: node.from, to: node.to });
    },
  });
  return result;
}

function finish(parse: PartialParse): Tree {
  for (;;) {
    const tree = parse.advance();
    if (tree) return tree;
  }
}

describe('bounded complete Markdown parse reuse', () => {
  it.each([
    fixture,
    'letters '.repeat(600),
    '- item **bold**\n  - child\n'.repeat(180),
    '```js\n' + 'const x = "**literal**";\n'.repeat(180) + '```',
    '<div><b>HTML</b><script>let x = 1;</script></div>\n\n' + fixture,
  ])('matches all oracle nodes and reuses only an exact complete Text: %s', (source) => {
    const parser = enhanced();
    const expected = nodes(oracle().parse(new DocInput(text(source))));
    const first = parser.parse(input(source));
    expect(nodes(first)).toEqual(expected);
    const second = parser.parse(input(source));
    expect(second).toBe(first);
    expect(nodes(second)).toEqual(expected);
    expect(completeParseCacheStats(parser)).toMatchObject({ hits: 1, misses: 1, entries: 1 });
    const changed = source.slice(0, 20) + 'z' + source.slice(21);
    expect(nodes(parser.parse(input(changed)))).toEqual(nodes(oracle().parse(input(changed))));
    expect(completeParseCacheStats(parser)?.misses).toBe(2);
  });

  it('never serializes Text to compare complete inputs', () => {
    const parser = enhanced();
    const first = input(fixture);
    parser.parse(first);
    const serialization = vi.spyOn(Text.prototype, 'toString').mockImplementation(() => {
      throw new Error('Whole Text serialization is forbidden');
    });
    try {
      expect(nodes(parser.parse(input(fixture)))).toEqual(nodes(oracle().parse(input(fixture))));
      expect(serialization).not.toHaveBeenCalled();
      expect(completeParseCacheStats(parser)?.hits).toBe(1);
    } finally {
      serialization.mockRestore();
    }
  });

  it('does not replace partial or disjoint parses with a cached whole tree', () => {
    const parser = enhanced();
    parser.parse(input(fixture));
    const parse = parser.startParse(input(fixture));
    expect(parse.parsedPos).toBe(0);
    expect(parse.stoppedAt).toBeNull();
    parse.stopAt(100);
    expect(parse.stoppedAt).toBe(100);
    expect(() => parse.stopAt(101)).toThrow(RangeError);
    const reference = oracle().startParse(input(fixture));
    reference.stopAt(100);
    expect(nodes(finish(parse))).toEqual(nodes(finish(reference)));
    expect(completeParseCacheStats(parser)).toMatchObject({ hits: 0, entries: 1 });
    const ranges = [
      { from: 10, to: 100 },
      { from: 200, to: 400 },
    ];
    expect(nodes(parser.parse(input(fixture), [], ranges))).toEqual(
      nodes(oracle().parse(input(fixture), [], ranges)),
    );
    expect(completeParseCacheStats(parser)).toMatchObject({ hits: 0, entries: 1, bypasses: 1 });
    const hit = parser.startParse(input(fixture));
    expect(hit.parsedPos).toBe(0);
    expect(finish(hit).length).toBe(fixture.length);
    expect(hit.parsedPos).toBe(fixture.length);
    expect(completeParseCacheStats(parser)?.hits).toBe(1);
  });

  it('never inserts a stopped parse into the complete cache', () => {
    const parser = enhanced();
    const partial = parser.startParse(input(fixture));
    partial.stopAt(200);
    finish(partial);
    expect(completeParseCacheStats(parser)?.entries).toBe(0);
    expect(nodes(parser.parse(input(fixture)))).toEqual(nodes(oracle().parse(input(fixture))));
    expect(completeParseCacheStats(parser)).toMatchObject({ hits: 0, entries: 1 });
  });

  it('matches the oracle through unique incremental edits and respects both budgets', () => {
    const parser = enhanced({ maxEntries: 2, maxTextUnits: fixture.length * 2 + 1000 });
    let doc = text(fixture);
    let tree = parser.parse(new DocInput(doc));
    let fragments = TreeFragment.addTree(tree);
    for (let index = 0; index < 128; index++) {
      const from = 12 + index;
      const insert = index % 5 === 0 ? '\n# 😀\n' : String(index % 10);
      const next = doc.replace(from, from + 1, text(insert));
      fragments = TreeFragment.applyChanges(fragments, [
        { fromA: from, toA: from + 1, fromB: from, toB: from + insert.length },
      ]);
      tree = parser.parse(new DocInput(next), fragments);
      expect(nodes(tree)).toEqual(nodes(oracle().parse(new DocInput(next))));
      fragments = TreeFragment.addTree(tree, fragments);
      doc = next;
      const stats = completeParseCacheStats(parser)!;
      expect(stats.entries).toBeLessThanOrEqual(2);
      expect(stats.retainedTextUnits).toBeLessThanOrEqual(fixture.length * 2 + 1000);
    }
    expect(completeParseCacheStats(parser)).toMatchObject({ hits: 0, misses: 129, evictions: 127 });
  });

  it('bypasses strings, small or over-budget input and a disabled cache', () => {
    const parser = enhanced({ maxTextUnits: fixture.length - 1 });
    for (const source of [fixture, 'small']) parser.parse(input(source));
    parser.parse(fixture);
    expect(completeParseCacheStats(parser)).toMatchObject({ bypasses: 3, hits: 0, entries: 0 });
    const disabled = enhanced({ maxEntries: 0 });
    disabled.parse(input(fixture));
    disabled.parse(input(fixture));
    expect(completeParseCacheStats(disabled)).toMatchObject({ bypasses: 2, hits: 0, entries: 0 });
  });

  it('uses LRU with exact text and deduplicates overlapping completed parses', () => {
    const parser = enhanced();
    const first = fixture + 'a';
    const second = fixture + 'b';
    const third = fixture + 'c';
    const original = parser.parse(input(first));
    parser.parse(input(second));
    expect(parser.parse(input(first))).toBe(original);
    parser.parse(input(third));
    expect(parser.parse(input(first))).toBe(original);
    expect(completeParseCacheStats(parser)).toMatchObject({ hits: 2, misses: 3, evictions: 1 });
    parser.parse(input(second));
    expect(completeParseCacheStats(parser)?.misses).toBe(4);
    const fresh = enhanced();
    const left = fresh.startParse(input(fixture));
    const right = fresh.startParse(input(fixture));
    expect(nodes(finish(left))).toEqual(nodes(finish(right)));
    expect(completeParseCacheStats(fresh)).toMatchObject({
      entries: 1,
      retainedTextUnits: fixture.length,
    });
  });

  it('evicts before exceeding the aggregate Text budget', () => {
    const parser = enhanced({ maxEntries: 8, maxTextUnits: fixture.length + 20 });
    parser.parse(input(fixture));
    parser.parse(input(fixture + 'unique'));
    expect(completeParseCacheStats(parser)).toMatchObject({
      entries: 1,
      retainedTextUnits: fixture.length + 6,
      evictions: 1,
    });
  });

  it('isolates caches and fully delegates custom grammar or nested language configuration', () => {
    const first = enhanced();
    const second = enhanced();
    first.parse(input(fixture));
    expect(completeParseCacheStats(second)?.entries).toBe(0);
    expect(Object.isFrozen(completeParseCacheStats(first))).toBe(true);
    for (const config of [
      { extensions: {} },
      { codeLanguages: () => null },
      { defaultCodeLanguage: markdownLanguage },
    ]) {
      const parser = createMarkdownSupport(config).language.parser as MarkdownParser;
      expect(isFixedMarkdownGrammar(parser)).toBe(false);
      expect(nodes(parser.parse(input(fixture)))).toEqual(nodes(oracle().parse(input(fixture))));
      parser.parse(input(fixture));
      expect(completeParseCacheStats(parser)).toMatchObject({
        enabled: false,
        hits: 0,
        bypasses: 2,
        entries: 0,
      });
    }
  });

  it('rejects invalid complete-cache budgets', () => {
    for (const limits of [{ maxEntries: -1 }, { maxTextUnits: Infinity }, { minCacheLength: 0.5 }])
      expect(() => enhanced(limits)).toThrow(RangeError);
  });
});
