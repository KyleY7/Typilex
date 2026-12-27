import { describe, expect, it } from 'vitest';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';

const parser = createMarkdownSupport().language.parser;
function nodes(source: string, name: string) {
  const found: Array<{ from: number; to: number; text: string }> = [];
  parser.parse(source).iterate({
    enter(node) {
      if (node.name === name)
        found.push({ from: node.from, to: node.to, text: source.slice(node.from, node.to) });
    },
  });
  return found;
}

describe('public footnote grammar', () => {
  it('parses exact UTF-16 label and reference ranges', () => {
    const source = '甲😀[^长😀] tail\n\n[^长😀]: **body**';
    expect(nodes(source, 'FootnoteReference')).toEqual([{ from: 3, to: 9, text: '[^长😀]' }]);
    expect(nodes(source, 'FootnoteLabel').map((node) => node.text)).toEqual(['长😀', '长😀']);
    expect(nodes(source, 'FootnoteDefinitionMark').map((node) => node.text)).toEqual(['[^长😀]:']);
    expect(nodes(source, 'StrongEmphasis').map((node) => node.text)).toEqual(['**body**']);
  });
  it('keeps multiple paragraphs and nested blocks in one definition without consuming following prose', () => {
    const source =
      'use[^n]\n\n[^n]: first\n\n    second\n\n    - item\n\n    > quote\n\n    ```js\n    const x = 1\n    ```\n\nend';
    const definitions = nodes(source, 'FootnoteDefinition');
    expect(definitions).toHaveLength(1);
    expect(definitions[0]!.text).toBe(
      source.slice(source.indexOf('[^n]:'), source.indexOf('\n\nend')),
    );
    expect(nodes(source, 'FootnoteIndent').length).toBeGreaterThanOrEqual(5);
    expect(nodes(source, 'FencedCode')).toHaveLength(1);
    expect(nodes(source, 'Blockquote')).toHaveLength(1);
    expect(nodes(source, 'ListItem')).toHaveLength(1);
  });
  it('supports quoted and list-contained definitions with four relative indentation columns', () => {
    const source = '> [^q]: first\n>\n>     second\n\n- [^l]: first\n\n      second\n\nend';
    expect(nodes(source, 'FootnoteDefinition')).toHaveLength(2);
    expect(nodes(source, 'FootnoteIndent').map((node) => node.text)).toEqual(['    ', '    ']);
    expect(nodes(source, 'FootnoteLabel').map((node) => node.text)).toEqual(['q', 'l']);
  });
  it.each(['[^]', '[^a b]', '[^a\tb]', '[^a\nb]', '[^a[b]', '[^unclosed'])(
    'keeps malformed references literal: %s',
    (source) => {
      expect(nodes(source, 'FootnoteReference')).toEqual([]);
    },
  );
  it('does not recognize references in escaped, inline-code, fenced or raw HTML contexts', () => {
    const source =
      '\\[^a] `[^b]`\n\n```\n[^c]: code\n```\n\n<!-- [^d] -->\n\n<script>[^e]</script>';
    expect(nodes(source, 'FootnoteReference')).toEqual([]);
    expect(nodes(source, 'FootnoteDefinition')).toEqual([]);
  });
  it('keeps indented code definitions in code and regular link definitions in their own namespace', () => {
    expect(nodes('    [^n]: code', 'FootnoteDefinition')).toEqual([]);
    const source = '[n]: /u\n[^n]: note';
    expect(nodes(source, 'LinkReference')).toHaveLength(1);
    expect(nodes(source, 'FootnoteDefinition')).toHaveLength(1);
  });
  it.each(['FootnoteDefinition', 'FootnoteReference'])('honors explicit remove of %s', (name) => {
    const configured = createMarkdownSupport({ extensions: { remove: [name] } }).language.parser;
    expect(configured.parse('x[^n]\n\n[^n]: note').toString()).not.toContain('Footnote');
  });
});
