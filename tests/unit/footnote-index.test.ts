import { describe, expect, it, vi } from 'vitest';
import { EditorState, Text } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { footnoteState } from '../../src/renderer/editor/footnote-state';
import {
  buildFootnoteIndex,
  changedFootnoteLabels,
  type FootnoteIndex,
} from '../../src/shared/markdown/footnotes';

const parser = createMarkdownSupport().language.parser;
function parse(source: string, parsedTo = source.length) {
  const doc = Text.of(source.split('\n')),
    tree = parser.parse(source);
  return { doc, tree, index: buildFootnoteIndex(doc, tree, parsedTo) };
}
function stateFor(source: string) {
  return EditorState.create({ doc: source, extensions: [createMarkdownSupport(), footnoteState] });
}
function snapshot(index: FootnoteIndex) {
  const definitions = [],
    uses = [];
  for (const cursor = index.definitions.iter(); cursor.value; cursor.next())
    definitions.push(index.definitionAt(cursor.from));
  for (const cursor = index.uses.iter(); cursor.value; cursor.next())
    uses.push(index.useAt(cursor.from));
  return { definitions, uses, notes: [...index.labels].map((label) => [label, index.note(label)]) };
}

describe('incremental footnote definitions, occurrences and numbering', () => {
  it('numbers by first main-text occurrence while preserving physical UTF-16 ranges', () => {
    const source = '甲😀[^b] then[^a] again[^b] missing[^x]\n\n[^a]: A\n\n[^b]: B';
    const { index } = parse(source);
    expect(index.note('b')?.number).toBe(1);
    expect(index.note('a')?.number).toBe(2);
    expect(index.note('b')?.references.map((use) => use.from)).toEqual([
      3,
      source.indexOf('[^b]', 5),
    ]);
    expect(index.note('b')?.definition.from).toBe(source.indexOf('[^b]:'));
    expect(index.note('x')).toBeUndefined();
    expect(index.useAt(source.indexOf('[^x]'))?.label).toBe('x');
    expect(index.referenceAt(3)?.use).toMatchObject({ from: 3, to: 7, sourceLabel: 'b' });
  });
  it('matches Unicode-folded labels without altering their original spelling', () => {
    const { index } = parse('use[^STRASSE] and[^σ]\n\n[^Straße]: A\n\n[^ς]: B');
    expect(index.note('strasse')?.definition.sourceLabel).toBe('Straße');
    expect(index.note('σ')?.references[0]?.sourceLabel).toBe('σ');
  });
  it('keeps duplicate definitions visible in the index and resolves the first nonempty definition', () => {
    const source = 'use[^n]\n\n[^n]:\n\n[^n]: first\n\n[^N]: second';
    const { index } = parse(source);
    expect(index.definitions.size).toBe(3);
    expect(index.note('n')?.definition.from).toBe(source.indexOf('[^n]: first'));
    expect(index.definitionAt(source.indexOf('[^n]:'))?.hasContent).toBe(false);
  });
  it('does not number references that occur only inside unreferenced definitions', () => {
    const { index } = parse('[^orphan]: text[^a]\n\n[^a]: A\n\nend');
    expect(index.definition('a')).toBeDefined();
    expect(index.note('a')).toBeUndefined();
    expect(index.note('orphan')).toBeUndefined();
  });
  it('numbers reachable nested references after main text and terminates cycles', () => {
    const source = 'use[^b] and[^a]\n\n[^a]: A[^c]\n\n[^b]: B[^b][^c]\n\n[^c]: C[^a]';
    const { index } = parse(source);
    expect(['b', 'a', 'c'].map((label) => index.note(label)?.number)).toEqual([1, 2, 3]);
    expect(index.note('b')?.references).toHaveLength(2);
    expect(index.note('a')?.references).toHaveLength(2);
    expect(index.note('c')?.references).toHaveLength(2);
    const inside = index.useAt(source.indexOf('[^c]'))!;
    expect(inside.ownerFrom).toBe(source.indexOf('[^a]:'));
  });
  it('does not traverse code, images, comments and raw HTML as footnote uses or definitions', () => {
    const { index } = parse(
      '`[^a]` ![alt[^a]](x) <!--[^a]-->\n\n```\n[^a]: fake\n```\n\n<script>[^a]</script>\n\n[^a]: real',
    );
    expect(index.uses.size).toBe(0);
    expect(index.definitions.size).toBe(1);
  });
  it('reuses the exact index for selection-only transactions', () => {
    const state = stateFor('use[^a]\n\n[^a]: A');
    const next = state.update({ selection: { anchor: 2 } }).state;
    expect(next.field(footnoteState)).toBe(state.field(footnoteState));
  });
  it('keeps unknown suffixes raw and does not allocate a missing definition number', () => {
    const source = 'use[^a]\n\n[^a]: A';
    expect(parse(source, source.indexOf('[^a]:')).index.note('a')).toBeUndefined();
    expect(parse(source).index.note('a')?.number).toBe(1);
  });
  it('changes all affected numbers when an earlier main-text reference is inserted', () => {
    let state = stateFor('use[^a] then[^b]\n\n[^a]: A\n\n[^b]: B\n\n[^c]: C');
    state = state.update({ changes: { from: 0, insert: '[^c] ' } }).state;
    const index = state.field(footnoteState).index;
    expect(['c', 'a', 'b'].map((label) => index.note(label)?.number)).toEqual([1, 2, 3]);
    expect(state.field(footnoteState).changedRanges.length).toBeGreaterThanOrEqual(6);
  });
  it('maps unmodified definitions and owner offsets without invalidating their presentation', () => {
    const source = 'plain\n\nuse[^a]\n\n[^a]: A[^a]';
    const before = stateFor(source),
      old = before.field(footnoteState).index;
    const after = before.update({ changes: { from: 1, insert: 'x' } }).state;
    const index = after.field(footnoteState).index;
    expect(index.note('a')?.definition.from).toBe(old.note('a')!.definition.from + 1);
    expect(changedFootnoteLabels(old, index).size).toBe(0);
    const nested = index.note('a')!.references[1]!;
    expect(nested.ownerFrom).toBe(index.note('a')?.definition.from);
  });
  it('updates a moved duplicate winner and all its reachable references after deletion', () => {
    const source = 'use[^a]\n\n[^a]: first[^b]\n\n[^a]: second[^c]\n\n[^b]: B\n\n[^c]: C';
    let state = stateFor(source);
    expect(state.field(footnoteState).index.note('b')?.number).toBe(2);
    const from = source.indexOf('[^a]:'),
      to = source.indexOf('[^a]:', from + 1);
    state = state.update({ changes: { from, to } }).state;
    const index = state.field(footnoteState).index;
    expect(index.note('b')).toBeUndefined();
    expect(index.note('c')?.number).toBe(2);
    expect(snapshot(index)).toEqual(snapshot(parse(state.doc.sliceString(0)).index));
  });
  it('matches parsed-prefix and completed indices through 800 seeded definition/reference/container boundary edits', () => {
    let state = stateFor('main[^a][^b]\n\n> [^a]: A[^b]\n>\n>     second\n\n[^b]: B[^a]\n\nend');
    let random = 113;
    for (let i = 0; i < 800; i++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const from = random % (state.doc.length + 1);
      state = state.update({
        changes: {
          from,
          to: Math.min(state.doc.length, from + (i % 3 === 0 ? 1 : 0)),
          insert: ['[', ']', '^', ':', '\n', ' ', 'a', '>', '`', '😀'][i % 10]!,
        },
      }).state;
      const current = state.field(footnoteState);
      expect(
        snapshot(current.index),
        `parsed footnote edit ${i}: ${current.parsedTo}/${state.doc.length}`,
      ).toEqual(snapshot(buildFootnoteIndex(state.doc, current.tree, current.parsedTo)));
      expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
      state = state.update({}).state;
      expect(snapshot(state.field(footnoteState).index), `complete footnote edit ${i}`).toEqual(
        snapshot(parse(state.doc.sliceString(0)).index),
      );
    }
  });
  it('does not serialize the immutable Text while updating the index', () => {
    let state = stateFor('main[^a]\n\n[^a]: A');
    const spy = vi.spyOn(state.doc, 'toString').mockImplementation(() => {
      throw new Error('No serialization');
    });
    try {
      state = state.update({ changes: { from: 1, insert: 'x' } }).state;
      expect(state.field(footnoteState).index.note('a')?.number).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});
