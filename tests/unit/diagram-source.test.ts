import { describe, expect, it } from 'vitest';
import { EditorState, Text } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import {
  buildDiagramIndex,
  diagramSource,
  type DiagramIndex,
} from '../../src/shared/markdown/diagram-source';
import { diagramState, setDiagramsEnabled } from '../../src/renderer/editor/diagram-state';
const parser = createMarkdownSupport().language.parser;
const normalized = (index: DiagramIndex) =>
  index
    .expressions()
    .map(({ from, to, code, bodyFrom, bodyTo }) => ({ from, to, code, bodyFrom, bodyTo }));
function stateFor(doc: string) {
  let state = EditorState.create({ doc, extensions: [createMarkdownSupport(), diagramState] });
  expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
  state = state.update({}).state;
  return state;
}
describe('literal Mermaid fence sources and incremental identities', () => {
  it.each([
    ['```mermaid\ngraph TD\n  A-->B\n```', 'graph TD\n  A-->B'],
    ['~~~MeRmAiD\ngraph TD\n  A-->B\n~~~~', 'graph TD\n  A-->B'],
    ['  ```mermaid\n  graph TD\n    A-->B\n  ```', 'graph TD\n  A-->B'],
    ['> ```mermaid\n> graph TD\n>   A-->B\n> ```', 'graph TD\n  A-->B'],
    ['- ```mermaid\n  graph TD\n    A-->B\n  ```', 'graph TD\n  A-->B'],
    ['> - ```mermaid\n>   graph TD\n>     A-->B\n>   ```', 'graph TD\n  A-->B'],
    ['- > ```mermaid\n  > graph TD\n  >   A-->B\n  > ```', 'graph TD\n  A-->B'],
    ['[^n]: ```mermaid\n    graph TD\n      A-->B\n    ```', 'graph TD\n  A-->B'],
    ['> ```mermaid\n> graph TD\n>\n>   A-->B\n>\n> ```', 'graph TD\n\n  A-->B\n'],
    ['```mermaid\n\ngraph TD\n\n```', '\ngraph TD\n'],
  ])('extracts actual code without container prefixes: %s', (source, code) => {
    const index = stateFor(source).field(diagramState).index;
    expect(index.expressions()).toHaveLength(1);
    expect(index.expressions()[0]!.code).toBe(code);
    expect(index.expressions()[0]!.bodyFrom).toBe(source.indexOf('\n') + 1);
  });
  it.each([
    '```js\ngraph TD\n```',
    '```mermaid\ngraph TD',
    '```mermaid\n\n```',
    '`mermaid`',
    '    ```mermaid\n    graph TD\n    ```',
    '<!--\n```mermaid\ngraph TD\n```\n-->',
    '---\nx: |\n  ```mermaid\n  graph TD\n  ```\n---',
  ])('retains ordinary, empty, opaque and unfinished input as source: %s', (source) => {
    expect(stateFor(source).field(diagramState).index.expressions()).toEqual([]);
  });
  it('preserves escaped symbols, HTML, entities, indentation, Chinese and UTF-16 source coordinates', () => {
    const source = '甲😀\n\n```mermaid\ngraph TD\n  A["<img>&amp;\\x中文"]\n```\n\nend',
      expression = stateFor(source).field(diagramState).index.expressions()[0]!;
    expect(expression.from).toBe(5);
    expect(expression.to).toBe(source.indexOf('\n\nend'));
    expect(expression.code).toBe('graph TD\n  A["<img>&amp;\\x中文"]');
  });
  it('reuses mapped identities for unrelated source edits and preferences', () => {
    let state = stateFor('body\n\n```mermaid\ngraph TD\nA-->B\n```');
    const original = state.field(diagramState);
    state = state.update({ changes: { from: 0, insert: 'prefix ' } }).state;
    expect(state.field(diagramState).index.expressions()[0]!.identity).toBe(
      original.index.expressions()[0]!.identity,
    );
    const before = state.field(diagramState);
    state = state.update({ effects: setDiagramsEnabled.of(false) }).state;
    expect(state.field(diagramState).index).toBe(before.index);
    expect(state.field(diagramState).enabled).toBe(false);
    expect(state.field(diagramState).documentIdentity).toBe(original.documentIdentity);
  });
  it('does not infer a diagram from an unrelated syntax node or unparsed suffix', () => {
    const source = 'text\n\n```mermaid\ngraph TD\n```',
      doc = Text.of(source.split('\n')),
      tree = parser.parse(source);
    expect(diagramSource(doc, tree.topNode.getChild('Paragraph')!)).toBeUndefined();
    expect(buildDiagramIndex(doc, tree, source.length - 1).expressions()).toEqual([]);
  });
  it('matches fresh parsed-prefix and completed indices through 700 seeded fence and container edits', () => {
    let state = stateFor(
        '```mermaid\ngraph TD\nA-->B\n```\n\n> ```mermaid\n> pie\n> "中文" : 4\n> ```\n\nend',
      ),
      seed = 0x924aa;
    for (let i = 0; i < 700; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const from = seed % (state.doc.length + 1),
        to = Math.min(state.doc.length, from + ((seed >>> 10) % 3));
      state = state.update({
        changes: {
          from,
          to,
          insert: ['`', '~', '\n', ' ', '>', 'mermaid', '😀', '[', ']'][i % 9]!,
        },
      }).state;
      const current = state.field(diagramState);
      expect(normalized(current.index), `prefix ${i}`).toEqual(
        normalized(buildDiagramIndex(state.doc, current.tree, current.parsedTo)),
      );
      expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
      state = state.update({}).state;
      expect(normalized(state.field(diagramState).index), `complete ${i}`).toEqual(
        normalized(buildDiagramIndex(state.doc, parser.parse(state.doc.toString()))),
      );
    }
  });
});
