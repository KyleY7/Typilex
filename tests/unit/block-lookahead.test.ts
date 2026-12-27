import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { TreeFragment, type Tree } from '@lezer/common';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { blockLookaheadSnapshot } from '../../src/shared/markdown/block-lookahead';
const parser = createMarkdownSupport().language.parser;
function edit(source: string, tree: Tree, from: number, to: number, insert: string) {
  const text = source.slice(0, from) + insert + source.slice(to);
  const fragments = TreeFragment.applyChanges(
    TreeFragment.addTree(tree),
    [{ fromA: from, toA: to, fromB: from, toB: from + insert.length }],
    0,
  );
  const actual = parser.parse(text, fragments);
  expect(actual.toString()).toBe(parser.parse(text).toString());
  return { source: text, tree: actual };
}
describe('external block lookahead and fragment reuse', () => {
  it('records the whole closing line and newline for both a block and its preceding paragraph', () => {
    const tree = parser.parse('before\n$$\nx\n$$\nend');
    expect(blockLookaheadSnapshot(tree)).toEqual([
      { ownerFrom: 0, ownerTo: 6, readTo: 15, throughEnd: false },
      { ownerFrom: 7, ownerTo: 14, readTo: 15, throughEnd: false },
    ]);
  });
  it('records the EOF condition even when all delimiter characters are inside the block', () => {
    expect(blockLookaheadSnapshot(parser.parse('before\n$$\nx\n$$'))).toEqual([
      { ownerFrom: 0, ownerTo: 6, readTo: 14, throughEnd: true },
      { ownerFrom: 7, ownerTo: 14, readTo: 14, throughEnd: true },
    ]);
  });
  it('does not reuse the preceding paragraph when editing a closing-line newline 600 characters later', () => {
    const source = 'before\n$$\n' + 'x\n'.repeat(300) + '$$ \n\n# after';
    const changed = edit(
      source,
      parser.parse(source),
      source.lastIndexOf('$$ ') + 3,
      source.lastIndexOf('$$ ') + 4,
      '>',
    );
    expect(changed.tree.toString()).not.toContain('BlockMath');
    expect(changed.tree.topNode.firstChild?.to).toBe(changed.source.indexOf('\n# after'));
  });
  it('invalidates an old negative dependency when a distant closer is inserted', () => {
    const source = 'before\n$$\n' + 'x\n'.repeat(300) + '\n# after';
    const changed = edit(
      source,
      parser.parse(source),
      source.indexOf('\n# after'),
      source.indexOf('\n# after'),
      '$$\n',
    );
    expect(changed.tree.toString()).toContain('BlockMath');
    expect(changed.tree.topNode.firstChild?.to).toBe(6);
  });
  it('inherits proofs through unrelated tail edits before a later closing-boundary edit', () => {
    let source = 'before\n$$\n' + 'x\n'.repeat(200) + '$$ \n\n# tail\n\nend',
      tree = parser.parse(source);
    for (let i = 0; i < 3; i++) {
      const changed = edit(source, tree, source.length, source.length, 'z');
      source = changed.source;
      tree = changed.tree;
      expect(
        blockLookaheadSnapshot(tree).some(
          (range) => range.ownerFrom === 0 && range.readTo === source.indexOf('$$ \n') + 4,
        ),
      ).toBe(true);
    }
    const changed = edit(
      source,
      tree,
      source.indexOf('$$ \n') + 3,
      source.indexOf('$$ \n') + 4,
      '>',
    );
    expect(changed.tree.toString()).not.toContain('BlockMath');
  });
  it('keeps an unclosed YAML dependency through successive parses and recognizes a newly appended close', () => {
    let source = '---\nvalue\n\n# inside\n\n' + 'body\n\n'.repeat(100),
      tree = parser.parse(source);
    expect(tree.toString()).not.toContain('Frontmatter');
    for (let i = 0; i < 3; i++) {
      const changed = edit(
        source,
        tree,
        source.indexOf('body'),
        source.indexOf('body') + 4,
        'body' + i,
      );
      source = changed.source;
      tree = changed.tree;
      expect(
        blockLookaheadSnapshot(tree).some((range) => range.ownerFrom === 0 && range.throughEnd),
      ).toBe(true);
    }
    const changed = edit(source, tree, source.length, source.length, '---\n\n# outside');
    expect(changed.tree.topNode.firstChild?.name).toBe('Frontmatter');
    const headings: string[] = [];
    changed.tree.iterate({
      enter(node) {
        if (node.name === 'ATXHeading1') headings.push(changed.source.slice(node.from, node.to));
      },
    });
    expect(headings).toEqual(['# outside']);
  });
  it('handles the same forward boundary in nested list/quote contexts', () => {
    const source = '- > before\n  > $$\n' + '  > x\n'.repeat(150) + '  > $$ \n\nend';
    const closing = source.lastIndexOf('$$ ') + 3;
    const changed = edit(source, parser.parse(source), closing, closing + 1, '>');
    expect(changed.tree.toString()).not.toContain('BlockMath');
  });
  it('CodeMirror completion remains equivalent after a far close and its removal', () => {
    const source = '---\nvalue\n\n# inner\n\n' + 'body\n\n'.repeat(100);
    let state = EditorState.create({ doc: source, extensions: [createMarkdownSupport()] });
    expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
    state = state.update({}).state;
    state = state.update({ changes: { from: state.doc.length, insert: '---\n\n# outside' } }).state;
    expect(ensureSyntaxTree(state, state.doc.length, 1000)?.toString()).toBe(
      parser.parse(state.doc.toString()).toString(),
    );
    state = state.update({}).state;
    state = state.update({
      changes: { from: source.length, to: source.length + 3, insert: 'xxx' },
    }).state;
    expect(ensureSyntaxTree(state, state.doc.length, 1000)?.toString()).toBe(
      parser.parse(state.doc.toString()).toString(),
    );
  });
});
