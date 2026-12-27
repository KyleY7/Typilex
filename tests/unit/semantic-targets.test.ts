import { describe, expect, it } from 'vitest';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { codeGrammar } from '../../src/renderer/editor/code-editing';
import { codeLanguageRegistry } from '../../src/renderer/editor/code-languages';
import {
  semanticTargetsMayExist,
  type SemanticTarget,
} from '../../src/shared/markdown/semantic-targets';
const parser = createMarkdownSupport().language.parser;
const kinds: SemanticTarget[] = [
  'references',
  'footnotes',
  'outline',
  'math',
  'diagrams',
  'callouts',
];
function flags(source: string, proof = true) {
  const tree = parser.parse(source);
  return kinds.map((kind) =>
    semanticTargetsMayExist(tree, kind, [{ from: 0, to: source.length }], proof),
  );
}
describe('bounded structural absence proofs', () => {
  it('proves that a large ordinary paragraph has none of the six semantic targets', () => {
    expect(flags('plain '.repeat(1000))).toEqual([false, false, false, false, false, false]);
  });
  it('retains every target kind when present, including targets after a large prefix', () => {
    const source =
      'plain '.repeat(1000) +
      '\n\n# Heading [link][id]\n\n[id]: https://example.test\n\n[^n]: note\n\ntext[^n] $x$\n\n[TOC]\n\n> [!NOTE]\n> body\n\n```mermaid\nflowchart TD\nA-->B\n```';
    expect(flags(source)).toEqual([true, true, true, true, true, true]);
  });
  it('does not interpret marker-looking source inside an ordinary code fence', () => {
    expect(
      flags('```js\n# heading [ref] [^n] $x$ > [!NOTE]\n```\n\n' + 'plain '.repeat(1000)),
    ).toEqual([false, false, false, false, true, false]);
  });
  it('ignores mounted Markdown code grammars when proving outer semantic absence', async () => {
    await codeLanguageRegistry.resolve('markdown')!.load();
    const source = '~~~markdown\n# hidden [ref] [^n] $x$\n~~~\n\n' + 'plain '.repeat(1000),
      tree = codeGrammar(true).language.parser.parse(source);
    expect(
      kinds.map((kind) =>
        semanticTargetsMayExist(tree, kind, [{ from: 0, to: source.length }], true),
      ),
    ).toEqual([false, false, false, false, true, false]);
  });
  it('does not apply an absence shortcut to unproven grammars or small scan intervals', () => {
    const source = 'plain '.repeat(1000),
      tree = parser.parse(source);
    expect(flags(source, false)).toEqual([true, true, true, true, true, true]);
    expect(
      kinds.map((kind) => semanticTargetsMayExist(tree, kind, [{ from: 0, to: 20 }], true)),
    ).toEqual([true, true, true, true, true, true]);
  });
  it('falls back conservatively beyond the text retention budget', () => {
    expect(flags('a'.repeat(1_048_577))).toEqual([true, true, true, true, true, true]);
  });
  it('falls back conservatively when the node scan budget is exhausted', () => {
    const source = '**x** '.repeat(26000);
    expect(flags(source)).toEqual([true, true, true, true, true, true]);
  });
});
