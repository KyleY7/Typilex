import { describe, expect, it } from 'vitest';
import { markdown, markdownLanguage, commonmarkLanguage } from '@codemirror/lang-markdown';
import { MarkdownParser } from '@lezer/markdown';
import type { SyntaxNode, Tree } from '@lezer/common';
import { extendedInlineSyntax } from '../../src/shared/markdown/inline-syntax';
import { gfmShortDelimiterTable } from '../../src/renderer/editor/gfm-table-fix';
import {
  createMarkdownSupport,
  inlineParserCacheStats,
} from '../../src/renderer/editor/markdown-parser';

function parser(
  config: Parameters<typeof createMarkdownSupport>[0] = {},
  limits: Parameters<typeof createMarkdownSupport>[1] = {},
) {
  return createMarkdownSupport(config, limits).language.parser as MarkdownParser;
}

function outline(tree: Tree): Array<{ name: string; from: number; to: number; depth: number }> {
  const result: Array<{ name: string; from: number; to: number; depth: number }> = [];
  function visit(node: SyntaxNode, depth: number) {
    result.push({ name: node.name, from: node.from, to: node.to, depth });
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child, depth + 1);
  }
  visit(tree.topNode, 0);
  return result;
}

const oracle = () =>
  markdown({ base: markdownLanguage, extensions: [gfmShortDelimiterTable, extendedInlineSyntax] })
    .language.parser as MarkdownParser;
const rich = '**bold** and *em* `code` [link](https://example.com) ~~strike~~ '.repeat(8);

describe('bounded exact Markdown inline parser adapter', () => {
  it('retains full language support and never modifies the shared base parser', () => {
    const original = (markdownLanguage.parser as MarkdownParser).parseInline;
    const support = createMarkdownSupport();
    expect(support.language.name).toBe('markdown');
    expect(support.support).toBeDefined();
    expect(support.language.parser).toBeInstanceOf(MarkdownParser);
    expect(support.language.parser).not.toBe(markdownLanguage.parser);
    expect((markdownLanguage.parser as MarkdownParser).parseInline).toBe(original);
  });

  it.each([
    'ASCII letters 012345\t text',
    '',
    'two spaces  \nhard break',
    'newline\nsoft break',
    'carriage\rreturn',
    '**nested *em*** and `**literal**` \\*escape\\*',
    '[label *em*](https://example.com "title") ![alt](image.png)',
    'www.example.com and user@example.com https://example.com',
    '&amp; &#65; <span>HTML</span> :smile: x~sub~ x^sup^ ~~strike~~',
    '# head\n\n- [x] task\n- item\n\n| A | B |\n| --- | --- |\n| c | d |',
    '> quote\n> **bold**\n\n```js\nconst x = "**literal**";\n```',
    rich,
  ])('matches the default complete tree before and after repeat: %s', (text) => {
    const enhanced = parser({}, { minCacheLength: 0 });
    const expected = outline(oracle().parse(text));
    expect(outline(enhanced.parse(text))).toEqual(expected);
    expect(outline(enhanced.parse(text))).toEqual(expected);
  });

  it('fast paths a proven plaintext alphabet without line breaks and keeps syntax delegation', () => {
    const enhanced = parser();
    for (const text of ['letters 0123\t ', '', 'unique ' + 'a'.repeat(100_000)]) {
      expect(enhanced.parseInline(text, 17)).toEqual(oracle().parseInline(text, 17));
    }
    expect(inlineParserCacheStats(enhanced)?.fastPaths).toBe(3);
    for (const text of [
      'x  \ny',
      'x\ry',
      'www.example.com',
      '**bold**',
      '中文 *字*',
      'a_b',
      ':smile:',
      'x^y^',
    ]) {
      expect(enhanced.parseInline(text, 17)).toEqual(oracle().parseInline(text, 17));
    }
    expect(inlineParserCacheStats(enhanced)?.delegations).toBe(8);
  });
  it('matches the unwrapped inline parser for punctuation and Unicode prose, including www exceptions', () => {
    const enhanced = parser(),
      original = oracle();
    for (const text of [
      '中文 "引号" -- ...',
      '𝔘nicode “quotes” — …',
      "don't 'quote'",
      'word--...',
      'words (text), yes!',
      'www.example.test',
      'WWW.example.test',
      'www.',
      'prefix www.example.test/path',
    ]) {
      expect(enhanced.parseInline(text, 17)).toEqual(original.parseInline(text, 17));
    }
    expect(inlineParserCacheStats(enhanced)?.fastPaths).toBe(5);
    let seed = 9937;
    const alphabet = Array.from('abcXYZ012 中文𝔘 \t"\'.,;-?!()“”‘’—–…');
    for (let index = 0; index < 500; index++) {
      let text = '';
      for (let j = 0; j < 80; j++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        text += alphabet[seed % alphabet.length];
      }
      if (index % 17 === 0) text += ' www.example.test';
      expect(enhanced.parseInline(text, index)).toEqual(original.parseInline(text, index));
    }
  });

  it('keys by exact content and offset and preserves complete nested absolute ranges', () => {
    const enhanced = parser();
    for (const prefix of ['', '# title\n\n', 'ordinary prefix\n\n', '']) {
      const source = prefix + rich;
      expect(outline(enhanced.parse(source))).toEqual(outline(oracle().parse(source)));
    }
    expect(inlineParserCacheStats(enhanced)).toMatchObject({ hits: 1, misses: 3, entries: 3 });
    const before = inlineParserCacheStats(enhanced)!;
    enhanced.parseInline(rich, 999);
    expect(inlineParserCacheStats(enhanced)).toMatchObject({ misses: before.misses + 1 });
    expect(enhanced.parseInline(rich, 999)).toEqual(oracle().parseInline(rich, 999));
  });

  it('does not let caller mutations of the top-level result array poison a hit', () => {
    const enhanced = parser();
    const first = enhanced.parseInline(rich, 0);
    const expected = first.slice();
    first.length = 0;
    const second = enhanced.parseInline(rich, 0);
    expect(second).toEqual(expected);
    second.reverse();
    second.pop();
    expect(enhanced.parseInline(rich, 0)).toEqual(expected);
  });

  it('honors LRU entry limits and retained UTF-16 text budgets for unique edits', () => {
    const enhanced = parser(
      {},
      { maxEntries: 3, maxTextUnits: rich.length * 3, minCacheLength: 0 },
    );
    for (let index = 0; index < 128; index++) {
      const text = rich.slice(0, -4) + String(index).padStart(4, '0');
      expect(outline(enhanced.parse(text))).toEqual(outline(oracle().parse(text)));
      expect(inlineParserCacheStats(enhanced)!.entries).toBeLessThanOrEqual(3);
      expect(inlineParserCacheStats(enhanced)!.retainedTextUnits).toBeLessThanOrEqual(
        rich.length * 3,
      );
    }
    expect(inlineParserCacheStats(enhanced)).toMatchObject({
      misses: 128,
      evictions: 125,
      hits: 0,
    });
    const small = parser({}, { maxEntries: 2, minCacheLength: 0 });
    small.parseInline('**a**', 0);
    small.parseInline('**b**', 0);
    small.parseInline('**a**', 0);
    small.parseInline('**c**', 0);
    small.parseInline('**a**', 0);
    expect(inlineParserCacheStats(small)).toMatchObject({ hits: 2, misses: 3, entries: 2 });
    small.parseInline('**b**', 0);
    expect(inlineParserCacheStats(small)).toMatchObject({ hits: 2, misses: 4 });
  });

  it('bypasses over-budget leaves, short leaves and a disabled cache', () => {
    const enhanced = parser({}, { maxTextUnits: 4, minCacheLength: 2 });
    enhanced.parseInline('**long**', 0);
    enhanced.parseInline('*', 0);
    expect(inlineParserCacheStats(enhanced)).toMatchObject({
      bypasses: 2,
      entries: 0,
      retainedTextUnits: 0,
    });
    const disabled = parser({}, { maxEntries: 0, minCacheLength: 0 });
    disabled.parseInline(rich, 0);
    disabled.parseInline(rich, 0);
    expect(inlineParserCacheStats(disabled)).toMatchObject({ hits: 0, delegations: 2, entries: 0 });
  });

  it('isolates independently created parser caches', () => {
    const first = parser();
    const second = parser();
    first.parseInline(rich, 0);
    first.parseInline(rich, 0);
    expect(inlineParserCacheStats(first)).toMatchObject({ hits: 1, entries: 1 });
    expect(inlineParserCacheStats(second)).toMatchObject({ hits: 0, entries: 0 });
    second.parseInline(rich, 0);
    expect(inlineParserCacheStats(second)).toMatchObject({ misses: 1 });
    expect(Object.isFrozen(inlineParserCacheStats(first))).toBe(true);
  });

  it('fully delegates custom inline grammar even for ordinary ASCII and repeated content', () => {
    let calls = 0;
    const custom: Parameters<typeof createMarkdownSupport>[0] = {
      extensions: {
        defineNodes: ['CustomA'],
        parseInline: [
          {
            name: 'CustomA',
            parse(cx, next, pos) {
              calls++;
              return next === 65 ? cx.addElement(cx.elt('CustomA', pos, pos + 1)) : -1;
            },
          },
        ],
      },
    };
    const enhanced = parser(custom, { minCacheLength: 0 });
    expect(enhanced.parseInline('AAA', 10)).toHaveLength(3);
    expect(enhanced.parseInline('AAA', 10)).toHaveLength(3);
    expect(calls).toBe(6);
    expect(inlineParserCacheStats(enhanced)).toMatchObject({
      enabled: false,
      hits: 0,
      fastPaths: 0,
      entries: 0,
      delegations: 2,
    });
    const commonmark = parser({ base: commonmarkLanguage }, { minCacheLength: 0 });
    expect(commonmark.parseInline('letters', 0)).toEqual([]);
    expect(inlineParserCacheStats(commonmark)).toMatchObject({
      enabled: false,
      delegations: 1,
      fastPaths: 0,
    });
  });

  it('rejects invalid cache budgets instead of creating an unbounded cache', () => {
    for (const limits of [{ maxEntries: -1 }, { maxTextUnits: Infinity }, { minCacheLength: 0.5 }])
      expect(() => createMarkdownSupport({}, limits)).toThrow(RangeError);
  });
});
