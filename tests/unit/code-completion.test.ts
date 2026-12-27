import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { CompletionContext } from '@codemirror/autocomplete';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import {
  codeGrammar,
  codeOptions,
  fenceLanguageCompletion,
  setCodeOptions,
} from '../../src/renderer/editor/code-editing';
import { codeLanguageRegistry } from '../../src/renderer/editor/code-languages';
import { syntaxTree } from '@codemirror/language';
import { renderDecisions } from '../../src/renderer/editor/live-preview/decisions';
function complete(source: string, explicit = false) {
  const position = source.indexOf('|'),
    doc = source.replace('|', '');
  const state = EditorState.create({ doc, extensions: [createMarkdownSupport()] });
  return fenceLanguageCompletion(new CompletionContext(state, position, explicit));
}
describe('code fence language completion', () => {
  it('ignores a nested Markdown fence inside a mounted code grammar', async () => {
    await codeLanguageRegistry.resolve('markdown')!.load();
    const source = '~~~markdown\n```py|\n~~~',
      position = source.indexOf('|');
    const state = EditorState.create({
      doc: source.replace('|', ''),
      extensions: [codeGrammar(true)],
    });
    expect(fenceLanguageCompletion(new CompletionContext(state, position, true))).toBeNull();
  });
  it.each([
    '~~~markdown\n# heading **bold**\n~~~\n\nend',
    '> ~~~markdown\n> # heading **bold**\n> ~~~\n\nend',
    '- ~~~markdown\n  # heading **bold**\n  ~~~\n\nend',
    '[^n]: intro\n\n    ~~~markdown\n    # heading **bold**\n    ~~~\n\nend',
  ])('keeps mounted Markdown entirely literal in its container: %s', async (source) => {
    await codeLanguageRegistry.resolve('markdown')!.load();
    const state = EditorState.create({
      doc: source,
      selection: { anchor: source.length },
      extensions: [codeGrammar(true)],
    });
    const decision = renderDecisions(state.doc, syntaxTree(state), state.selection, {
      sourceMode: false,
    });
    const from = source.indexOf('~~~'),
      to = source.lastIndexOf('~~~') + 3;
    for (const ranges of [
      decision.blockWidgets,
      decision.inlineWidgets,
      decision.hiddenRanges,
      decision.styleMarks,
    ])
      expect(ranges.some((range) => range.from < to && range.to > from)).toBe(false);
    expect(state.doc.toString()).toBe(source);
  });
  it.each(['```py|', '> ```py|', '- ```py|', '> - ~~~py|', '[^n]: ```py|'])(
    'offers Python in the actual opening info: %s',
    (source) => {
      const result = complete(source);
      expect(result?.options.some((option) => option.displayLabel === 'Python')).toBe(true);
      expect(result?.from).toBe(source.indexOf('py'));
    },
  );
  it('offers Mermaid as a separate diagram kind and supports explicit complete catalogue', () => {
    expect(complete('```merm|')?.options[0]?.label).toBe('mermaid');
    expect(complete('```|', true)?.options).toHaveLength(144);
    expect(complete('```|')).toBeNull();
  });
  it.each([
    'text :py|',
    '`py|`',
    '```js\npy|\n```',
    '```js linenos py|',
    '---\nkey: ```py|\n---',
    '<div>\n```py|\n</div>',
  ])('does not complete outside an opening language slot: %s', (source) =>
    expect(complete(source, true)).toBeNull(),
  );
  it('changes code options without changing source, selection or creating a document edit', () => {
    const initial = EditorState.create({
      doc: '中文😀\n```js\nconst x=1\n```',
      selection: { anchor: 2 },
      extensions: [codeOptions],
    });
    const transaction = initial.update({
      effects: setCodeOptions.of({ lineNumbers: true, highlighting: false }),
    });
    expect(transaction.docChanged).toBe(false);
    expect(transaction.state.doc).toBe(initial.doc);
    expect(transaction.state.selection).toBe(initial.selection);
    expect(transaction.state.field(codeOptions)).toEqual({
      lineNumbers: true,
      highlighting: false,
    });
  });
});
