import { describe, expect, it } from 'vitest';
import { TreeFragment } from '@lezer/common';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';

function tree(source: string) {
  return createMarkdownSupport().language.parser.parse(source);
}
function tables(source: string) {
  const result: Array<[number, number]> = [];
  tree(source).iterate({
    enter(node) {
      if (node.name === 'Table') result.push([node.from, node.to]);
    },
  });
  return result;
}

describe('GFM short delimiter parser integration', () => {
  it.each(['A | B\n- | -\nx | y', '> A | B\n> - | -\n> x | y', '- A | B\n  - | -\n  x | y'])(
    'recognizes valid short delimiters in %s',
    (source) => {
      expect(tables(source)).toHaveLength(1);
      expect(tree(source).toString()).toContain('TableHeader');
      expect(tree(source).toString()).toContain('TableRow');
    },
  );

  it.each([
    '# A | B\n- | -',
    '```\nA | B\n- | -\n```',
    '    A | B\n    - | -',
    'A | B\n> - | -',
    'A | B\n- | - | -',
    '> A | B\n- | -',
  ])('respects block precedence/context in %s', (source) => {
    expect(tables(source)).toEqual([]);
  });

  it.each(['# next', '> quote', '- list', '1. ordered', '---', '```js', '<div>html'])(
    'ends the table before %s',
    (following) => {
      const source = `A | B\n- | -\nx | y\n${following}`;
      expect(tables(source)).toEqual([[0, 17]]);
    },
  );

  it('ends on a blank line and keeps later source outside the table', () => {
    const source = 'A | B\n- | -\nx | y\n\nafter';
    expect(tables(source)).toEqual([[0, 17]]);
    expect(tree(source).topNode.lastChild?.name).toBe('Paragraph');
  });

  it('preserves continued plain rows without a pipe', () => {
    const source = 'A | B\n- | -\nx\ny';
    expect(tables(source)).toEqual([[0, source.length]]);
    expect(
      tree(source)
        .toString()
        .match(/TableRow/g),
    ).toHaveLength(2);
  });

  it('keeps reusable fragments equivalent to fresh parsing through edits and delimiter changes', () => {
    const parser = createMarkdownSupport().language.parser;
    let source = 'intro\n\nA | B\n- | -\nx | y\n\nend';
    let previous = parser.parse(source);
    const changes = [
      { from: 23, to: 24, insert: '中文😀' },
      { from: 0, to: 0, insert: 'before\n\n' },
      { from: 21, to: 22, insert: '|' },
      { from: 21, to: 22, insert: '-' },
    ];
    for (const edit of changes) {
      const next = source.slice(0, edit.from) + edit.insert + source.slice(edit.to);
      const fragments = TreeFragment.applyChanges(TreeFragment.addTree(previous), [
        { fromA: edit.from, toA: edit.to, fromB: edit.from, toB: edit.from + edit.insert.length },
      ]);
      const incremental = parser.parse(next, fragments);
      expect(incremental.toString()).toBe(tree(next).toString());
      const nodes = (value: typeof previous) => {
        const result: Array<[string, number, number]> = [];
        value.iterate({
          enter(node) {
            result.push([node.name, node.from, node.to]);
          },
        });
        return result;
      };
      expect(nodes(incremental)).toEqual(nodes(tree(next)));
      source = next;
      previous = incremental;
    }
  });
});
