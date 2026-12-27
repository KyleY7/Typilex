import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';

const parser = createMarkdownSupport().language.parser;
function nodes(source: string, name: string) {
  const result: string[] = [];
  parser.parse(source).iterate({
    enter(node) {
      if (node.name === name) result.push(source.slice(node.from, node.to));
    },
  });
  return result;
}
describe('frontmatter and directory grammar', () => {
  it.each(['---\ntitle: 甲😀\n---', '\uFEFF---\r\ntitle: hi\r\n...\r', '---\n---'])(
    'owns only a complete initial fence: %s',
    (header) => {
      const source = header + '\n\n# body\n\n---\nother\n---';
      expect(nodes(source, 'Frontmatter')).toEqual([header]);
      expect(nodes(source, 'ATXHeading1')).toEqual(['# body']);
    },
  );
  it.each([
    '---\nunclosed\n# body',
    '\n---\ntitle: late\n---',
    ' ---\na: b\n---',
    '> ---\n> a: b\n> ---',
    '---x\na: b\n---',
    '---',
  ])('keeps incomplete or noninitial fences ordinary: %s', (source) => {
    expect(nodes(source, 'Frontmatter')).toEqual([]);
  });
  it('makes metadata content opaque to all Markdown semantics', () => {
    const source = '---\n# fake\n[r]: /evil\n[^n]: hidden\n[toc]\n---\n\n# real';
    expect(nodes(source, 'ATXHeading1')).toEqual(['# real']);
    for (const name of ['LinkReference', 'FootnoteDefinition', 'TableOfContents'])
      expect(nodes(source, name)).toEqual([]);
  });
  it('uses the CodeMirror Text input and updates after opening/closing fence edits', () => {
    let state = EditorState.create({
      doc: '---\n# inner\n---\n\n# outer',
      extensions: [createMarkdownSupport()],
    });
    expect(ensureSyntaxTree(state, state.doc.length, 1000)?.toString()).toContain('Frontmatter');
    state = state.update({ changes: { from: 12, to: 15, insert: 'xxx' } }).state;
    expect(ensureSyntaxTree(state, state.doc.length, 1000)?.toString()).not.toContain(
      'Frontmatter',
    );
    state = state.update({ changes: { from: 12, to: 15, insert: '---' } }).state;
    expect(ensureSyntaxTree(state, state.doc.length, 1000)?.toString()).toContain('Frontmatter');
  });
  it('recognizes case-insensitive standalone markers in root, quote and list blocks', () => {
    expect(nodes('[TOC]\n\n> [toc]\n\n- [ToC]', 'TableOfContents')).toEqual([
      '[TOC]',
      '[toc]',
      '[ToC]',
    ]);
  });
  it.each([
    'text [toc]',
    '[toc] suffix',
    '    [toc]',
    '`[toc]`',
    '```\n[toc]\n```',
    '<!-- [toc] -->',
    'text\n[toc]',
  ])('keeps inline/code/continued paragraph markers literal: %s', (source) => {
    expect(nodes(source, 'TableOfContents')).toEqual([]);
  });
  it.each(['Frontmatter', 'TableOfContents'])('honors explicit grammar removal: %s', (name) => {
    const configured = createMarkdownSupport({ extensions: { remove: [name] } }).language.parser;
    expect(configured.parse('---\na: b\n---\n\n[toc]').toString()).not.toContain(name);
  });
});
