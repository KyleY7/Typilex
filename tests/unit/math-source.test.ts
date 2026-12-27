import { describe, expect, it } from 'vitest';
import { Compartment, EditorState, Text } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { buildMathIndex, mathSource, type MathIndex } from '../../src/shared/markdown/math-source';
import { mathState } from '../../src/renderer/editor/math-state';
const parser = createMarkdownSupport().language.parser;
function stateFor(source: string) {
  return EditorState.create({
    doc: Text.of(source.split('\n')),
    extensions: [createMarkdownSupport(), mathState],
  });
}
function normalized(index: MathIndex) {
  return index.expressions().map(({ from, to, tex, display }) => ({ from, to, tex, display }));
}
function fresh(state: EditorState) {
  return buildMathIndex(state.doc, parser.parse(state.doc.toString()));
}
describe('literal math sources, identities and derived numbering', () => {
  it('keeps literal TeX, entities, escapes and exact UTF-16 source boundaries', () => {
    const source = '甲😀 $a &amp; \\alpha$ end',
      state = stateFor(source);
    expect(normalized(state.field(mathState).index)).toEqual([
      { from: 4, to: 20, tex: 'a &amp; \\alpha', display: false },
    ]);
    expect(state.doc.toString()).toBe(source);
  });
  it.each(['> $a\n> +b$', '- $a\n  +b$', '[^n]: $a\n    +b$'])(
    'removes only real Markdown continuation prefixes from multiline inline math: %s',
    (source) => {
      const state = stateFor(source),
        expression = state.field(mathState).index.expressions()[0]!;
      expect(expression.tex.replace(/\n +/g, '\n')).toBe('a\n+b');
      expect(expression.display).toBe(false);
    },
  );
  it('reconstructs block lines without quote/list/footnote prefixes, keeping delimiter-adjacent TeX whitespace', () => {
    const source = '> - $$\n>   x + \\text{a b}\n>   $$\n\n[^n]: $$y$$',
      state = stateFor(source);
    expect(
      state
        .field(mathState)
        .index.expressions()
        .map(({ tex, display }) => ({ tex, display })),
    ).toEqual([
      { tex: '\nx + \\text{a b}\n', display: true },
      { tex: 'y', display: true },
    ]);
  });
  it('applies GFM pipe unescaping once for a real math cell, leaving normal TeX escapes intact', () => {
    const source = '| A |\n| - |\n| $a\\|b + \\alpha$ |',
      state = stateFor(source);
    expect(state.field(mathState).index.expressions()[0]?.tex).toBe('a|b + \\alpha');
  });
  it('normalizes logical CRLF in TeX without modifying the source Text', () => {
    const source = '> $$\r\n> x\r\n> $$\r\n\r\nend',
      state = stateFor(source);
    expect(state.field(mathState).index.expressions()[0]?.tex).toBe('\nx\n');
    expect(state.doc.toString()).toBe(source);
  });
  it.each([
    '$$\n\n$$',
    '$$ $$',
    '---\nformula: "$x$"\n---',
    '`$x$`',
    '```\n$$\nx\n$$\n```',
    '<!-- $x$ -->',
    '![alt $x$](/u)',
  ])('does not index empty or opaque math: %s', (source) => {
    expect(stateFor(source).field(mathState).index.expressions()).toEqual([]);
  });
  it('does not let TeX-invalid but complete nonempty blocks disappear from source semantics', () => {
    const state = stateFor('$$\\invalidMacro{$$'),
      expression = state.field(mathState).index.expressions()[0]!;
    expect(expression.tex).toBe('\\invalidMacro{');
    expect(state.field(mathState).index.number(expression.identity)).toBe(1);
  });
  it('maps unrelated edits while retaining expression identity and current absolute positions', () => {
    const source = 'body\n\n$x$\n\n$$y$$\n\nend';
    let state = stateFor(source);
    const before = state.field(mathState).index.expressions();
    state = state.update({ changes: { from: 2, insert: 'new ' } }).state;
    const after = state.field(mathState).index.expressions();
    expect(after.map((item) => item.identity)).toEqual(before.map((item) => item.identity));
    expect(after.map((item) => item.from)).toEqual(before.map((item) => item.from + 4));
    expect(
      state.field(mathState).index.scannedRanges.every((range) => range.to < after[0]!.from),
    ).toBe(true);
  });
  it('allocates a new identity for changed TeX, keeps the document identity and preserves unrelated formulas', () => {
    let state = stateFor('$a$\n\n$b$');
    expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
    state = state.update({}).state;
    const previous = state.field(mathState),
      before = previous.index.expressions();
    state = state.update({ changes: { from: 1, to: 2, insert: 'c' } }).state;
    expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
    state = state.update({}).state;
    const current = state.field(mathState),
      after = current.index.expressions();
    expect(current.documentIdentity).toBe(previous.documentIdentity);
    expect(after[0]!.identity).not.toBe(before[0]!.identity);
    expect(after[1]!.identity).toBe(before[1]!.identity);
    expect(stateFor('$c$\n\n$b$').field(mathState).documentIdentity).not.toBe(
      current.documentIdentity,
    );
  });
  it('selection-only transactions reuse the complete math index', () => {
    const state = stateFor('$a$\n\n$$b$$');
    expect(state.update({ selection: { anchor: 1 } }).state.field(mathState)).toBe(
      state.field(mathState),
    );
  });
  it('numbers only nonempty display formulas in source order without changing stable identities', () => {
    let state = stateFor('$inline$\n\n$$a$$\n\n$$ $$\n\n$$b$$\n\nend');
    const before = state.field(mathState).index.expressions();
    expect(before.map((item) => state.field(mathState).index.number(item.identity))).toEqual([
      undefined,
      1,
      2,
    ]);
    state = state.update({ changes: { from: 0, insert: '$$first$$\n\n' } }).state;
    const index = state.field(mathState).index,
      after = index.expressions();
    expect(after.slice(1).map((item) => item.identity)).toEqual(
      before.map((item) => item.identity),
    );
    expect(after.map((item) => index.number(item.identity))).toEqual([1, undefined, 2, 3]);
    expect(index.expressionAt(after[2]!.from)?.identity).toBe(before[1]!.identity);
  });
  it('reuses identities after background parsing and respects grammar reconfiguration', () => {
    const language = new Compartment();
    let state = EditorState.create({
      doc: '$x$\n\n$$y$$',
      extensions: [language.of(createMarkdownSupport()), mathState],
    });
    const before = state.field(mathState).index.expressions();
    ensureSyntaxTree(state, state.doc.length, 1000);
    state = state.update({}).state;
    expect(
      state
        .field(mathState)
        .index.expressions()
        .map((item) => item.identity),
    ).toEqual(before.map((item) => item.identity));
    state = state.update({
      effects: language.reconfigure(
        createMarkdownSupport({ extensions: { remove: ['InlineMath'] } }),
      ),
    }).state;
    ensureSyntaxTree(state, state.doc.length, 1000);
    state = state.update({}).state;
    expect(
      state
        .field(mathState)
        .index.expressions()
        .map((item) => item.tex),
    ).toEqual(['y']);
  });
  it('the source helper rejects unrelated nodes and leaves incomplete coverage unnumbered', () => {
    const state = stateFor('plain\n\n$$a$$\n\n$$b$$'),
      tree = parser.parse(state.doc.toString());
    expect(mathSource(state.doc, tree.topNode.firstChild!)).toBeUndefined();
    const index = buildMathIndex(state.doc, tree, 14);
    expect(index.expressions().map((item) => item.tex)).toEqual(['a']);
  });
  it('matches fresh parsed-prefix and completed indices through 700 seeded math edits', () => {
    let state = stateFor('$a$\n\n> $$\n> b\n> $$\n\n- $c$\n\n$$d$$\n\nend'),
      seed = 0x38adc;
    for (let i = 0; i < 700; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const from = seed % (state.doc.length + 1),
        to = Math.min(state.doc.length, from + ((seed >>> 10) % 3));
      state = state.update({
        changes: {
          from,
          to,
          insert: ['$', '$$', '\n', ' ', '>', '-', '\\', 'x', '😀', '[^n]: '][i % 10]!,
        },
      }).state;
      const current = state.field(mathState);
      expect(normalized(current.index), `prefix ${i}`).toEqual(
        normalized(buildMathIndex(state.doc, current.tree, current.parsedTo)),
      );
      expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
      state = state.update({}).state;
      expect(normalized(state.field(mathState).index), `complete ${i}`).toEqual(
        normalized(fresh(state)),
      );
    }
  });
});
