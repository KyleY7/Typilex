import { describe, expect, it } from 'vitest';
import { EditorState, Text } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
const parser = createMarkdownSupport().language.parser;
function nodes(source: string, name: string) {
  const result: Array<{ from: number; to: number; text: string }> = [];
  parser.parse(source).iterate({
    enter(node) {
      if (node.name === name)
        result.push({ from: node.from, to: node.to, text: source.slice(node.from, node.to) });
    },
  });
  return result;
}
describe('pure inline and block math grammar', () => {
  it.each(['$x^2$', '$\\frac{a}{b}$', '$a\\$b$', '$a\n+b$', '[$x$](/u)', '**$x$**'])(
    'recognizes complete inline math without parsing TeX as Markdown: %s',
    (source) => {
      expect(nodes(source, 'InlineMath')).toHaveLength(1);
      expect(nodes(source, 'Superscript')).toEqual([]);
    },
  );
  it('retains exact UTF-16 ranges and shields Markdown punctuation inside math', () => {
    const source = '甲😀 $**x** + [^n]$ tail';
    expect(nodes(source, 'InlineMath')).toEqual([{ from: 4, to: 18, text: '$**x** + [^n]$' }]);
    expect(nodes(source, 'StrongEmphasis')).toEqual([]);
    expect(nodes(source, 'FootnoteReference')).toEqual([]);
  });
  it.each([
    '$ a$',
    '$a $',
    '$a$2',
    '$5 and $10',
    '$a',
    '\\$a$',
    '`$a$`',
    '```\n$a$\n```',
    '<!-- $a$ -->',
    '$$a$$',
    '$a$$',
    '$$$a$$$',
    '$\ntext$',
  ])('keeps empty, currency, escaped and protected inline syntax ordinary: %s', (source) => {
    expect(nodes(source, 'InlineMath')).toEqual([]);
  });
  it.each(['$$ x^2 $$', '$$\nx^2\n$$', '$$x^2\n+y\n$$', '$$\nx^2+y$$', '  $$\nx^2\n   $$'])(
    'recognizes complete root block math: %s',
    (source) => {
      expect(nodes(source, 'BlockMath')).toHaveLength(1);
      expect(nodes(source, 'InlineMath')).toEqual([]);
      expect(nodes(source, 'Superscript')).toEqual([]);
    },
  );
  it('keeps line and delimiter ranges sufficient to rebuild logical TeX while retaining physical prefixes', () => {
    const source = '> $$\n> x^2\n> +y\n> $$\n\n# after';
    expect(nodes(source, 'BlockMath')).toEqual([
      { from: 2, to: 20, text: '$$\n> x^2\n> +y\n> $$' },
    ]);
    expect(nodes(source, 'MathLine').map((node) => node.text)).toEqual(['', 'x^2', '+y', '']);
    expect(nodes(source, 'MathPrefix').map((node) => node.text)).toEqual(['> ', '> ', '> ']);
    expect(nodes(source, 'ATXHeading1').map((node) => node.text)).toEqual(['# after']);
  });
  it.each([
    '> $$\n>x\n> $$',
    '> $$\n   > x\n> $$',
    '- $$\n  x\n  $$',
    '- > $$\n  > x\n  > $$',
    '> - $$\n>   x\n>   $$',
    '- - $$\n    x\n    $$',
    '- para\n\n  $$\n  x\n  $$',
    '[^n]: $$\n    x\n    $$',
    '> [^n]: $$\n>     x\n>     $$',
    '- para\n\n\t$$\n\tx\n\t$$',
  ])('supports complete math in real quote/list/footnote containers: %s', (source) => {
    expect(nodes(source, 'BlockMath')).toHaveLength(1);
  });
  it.each([
    '$$\nx\n# after',
    '> $$\n> x\n\n$$\n\n# after',
    '- $$\n  x\n\n$$\n\n# after',
    '- $$\n  x\n- $$\n\n# after',
    '    $$\nx\n$$\n\n# after',
    '$$$\nx\n$$\n\n# after',
    '$$x$$ tail\n\n# after',
  ])('does not consume later constructs for an incomplete or invalid fence: %s', (source) => {
    expect(nodes(source, 'BlockMath')).toEqual([]);
    expect(nodes(source, 'ATXHeading1').map((node) => node.text)).toContain('# after');
  });
  it('treats math bodies as opaque to headings, references, footnotes and tables', () => {
    const source = '$$\n# fake\n[r]: /u\n[^n]: note\n| A |\n| - |\n$$\n\n# real';
    expect(nodes(source, 'ATXHeading1').map((node) => node.text)).toEqual(['# real']);
    for (const name of ['LinkReference', 'FootnoteDefinition', 'Table'])
      expect(nodes(source, name)).toEqual([]);
  });
  it('can interrupt an ordinary paragraph only after finding a complete block extent', () => {
    expect(nodes('before\n$$\nx\n$$\n\nafter', 'BlockMath')).toHaveLength(1);
    expect(nodes('before\n$$\nx\n\n# after', 'BlockMath')).toEqual([]);
  });
  it('honors independent removal of the two grammar rules', () => {
    for (const name of ['InlineMath', 'BlockMath']) {
      const configured = createMarkdownSupport({ extensions: { remove: [name] } }).language.parser;
      expect(configured.parse('$x$\n\n$$\ny\n$$').toString()).not.toContain(name);
    }
  });
  it('handles CodeMirror input, CRLF and escaped closing dollars without changing source', () => {
    const source = '> $$\r\n> x\\$\r\n> $$\r\n\r\nend',
      doc = Text.of(source.split('\n'));
    const state = EditorState.create({ doc, extensions: [createMarkdownSupport()] });
    expect(ensureSyntaxTree(state, state.doc.length, 1000)?.toString()).toContain('BlockMath');
    expect(state.doc.toString()).toBe(source);
  });
  it('keeps a 100k currency/whitespace candidate paragraph literal', () => {
    const source = '$5 and $10 '.repeat(10_000);
    expect(nodes(source, 'InlineMath')).toEqual([]);
  });
  it('matches fresh grammar through 500 seeded fence/container edits after public parse completion', () => {
    let state = EditorState.create({
        doc: '# H\n\n$a$\n\n> $$\n> x\n> $$\n\n- $$\n  y\n  $$\n\nend',
        extensions: [createMarkdownSupport()],
      }),
      seed = 0x5abc;
    for (let i = 0; i < 500; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const from = seed % (state.doc.length + 1),
        to = Math.min(state.doc.length, from + ((seed >>> 9) % 3));
      const change = {
        from,
        to,
        insert: ['$', '$$', '\\', ' ', '\n', '>', '-', '[^n]: ', '😀', '#'][i % 10]!,
      };
      state = state.update({ changes: change }).state;
      const tree = ensureSyntaxTree(state, state.doc.length, 1000);
      expect(tree).not.toBeNull();
      const fresh = parser.parse(state.doc.toString());
      expect(tree!.toString(), `edit ${i}`).toEqual(fresh.toString());
    }
  });
});
