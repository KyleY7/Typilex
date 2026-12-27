import { describe, expect, it } from 'vitest';
import { EditorState, type RangeSet, type RangeValue } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { livePreview } from '../../src/renderer/editor/live-preview/runtime';
import { referenceState } from '../../src/renderer/editor/reference-state';
import { footnoteState } from '../../src/renderer/editor/footnote-state';
import { outlineState } from '../../src/renderer/editor/outline-state';
import { mathState } from '../../src/renderer/editor/math-state';
import { diagramState } from '../../src/renderer/editor/diagram-state';
import { calloutState } from '../../src/renderer/editor/callout-state';
import { buildReferenceIndex } from '../../src/shared/markdown/references';
import { buildFootnoteIndex } from '../../src/shared/markdown/footnotes';
import { buildDocumentOutline } from '../../src/shared/markdown/document-outline';
import { buildMathIndex } from '../../src/shared/markdown/math-source';
import { buildDiagramIndex } from '../../src/shared/markdown/diagram-source';
import { buildCalloutIndex } from '../../src/shared/markdown/callouts';
import { changedSemanticRanges } from '../../src/shared/markdown/semantic-ranges';
function stateFor(source: string) {
  return complete(
    EditorState.create({ doc: source, extensions: [createMarkdownSupport(), livePreview()] }),
  );
}
function complete(state: EditorState) {
  expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
  return state.update({}).state;
}
function flat<T extends RangeValue>(ranges: RangeSet<T>) {
  const result = [];
  for (const cursor = ranges.iter(); cursor.value; cursor.next())
    result.push({
      from: cursor.from,
      to: cursor.to,
      value: Object.fromEntries(
        Object.entries(cursor.value).filter(([name]) => name !== 'identity'),
      ),
    });
  return result;
}
function oracle(state: EditorState) {
  const doc = state.doc,
    tree = syntaxTree(state),
    refs = buildReferenceIndex(doc, tree),
    notes = buildFootnoteIndex(doc, tree),
    outline = buildDocumentOutline(doc, tree, doc.length, refs);
  expect(flat(state.field(referenceState).index.definitions)).toEqual(flat(refs.definitions));
  expect(flat(state.field(referenceState).index.uses)).toEqual(flat(refs.uses));
  expect(flat(state.field(footnoteState).index.definitions)).toEqual(flat(notes.definitions));
  expect(flat(state.field(footnoteState).index.uses)).toEqual(flat(notes.uses));
  expect(state.field(outlineState).index.entries).toEqual(outline.entries);
  expect(flat(state.field(mathState).index.ranges)).toEqual(flat(buildMathIndex(doc, tree).ranges));
  expect(flat(state.field(diagramState).index.ranges)).toEqual(
    flat(buildDiagramIndex(doc, tree).ranges),
  );
  expect(flat(state.field(calloutState).index.contexts)).toEqual(
    flat(buildCalloutIndex(doc, tree).contexts),
  );
}
describe('bounded semantic scans for proven word edits', () => {
  it('preserves live reference, footnote and formula semantics across 500 localized word edits', () => {
    let state = stateFor(
      '# Remote [title][a] 中文😀\n\n- seed word:x [link][a] [^n] $x$\n  - nested [link][b]\n- sibling [^m] $z$\n\n[a]: https://a.test\n[b]: https://b.test\n\n[^n]: first\n[^m]: second\n\nend',
    );
    for (let index = 0; index < 500; index++) {
      const source = state.doc.toString(),
        start = source.indexOf('- seed');
      const from =
        index % 4 === 0
          ? source.indexOf('word:', start) + 5
          : index % 4 === 1
            ? source.indexOf('[link][', start) + 7
            : index % 4 === 2
              ? source.indexOf('[^', start) + 2
              : source.indexOf('$', start) + 1;
      const old = source[from]!,
        insert =
          index % 4 === 1
            ? old === 'a'
              ? 'b'
              : 'a'
            : index % 4 === 2
              ? old === 'n'
                ? 'm'
                : 'n'
              : old === 'x'
                ? 'y'
                : 'x';
      state = state.update({ changes: { from, to: from + 1, insert } }).state;
      for (const value of [
        state.field(referenceState).index,
        state.field(footnoteState).index,
        state.field(outlineState).index,
        state.field(mathState).index,
        state.field(diagramState).index,
      ])
        expect(value.scannedRanges.every((range) => range.to - range.from < 100)).toBe(true);
      oracle(state);
    }
  });
  it('rescans only the first item of a complete 100k list across every semantic index', () => {
    let state = stateFor(
      '- bench seed\n' + '- list **bold** item\n  - nested item\n'.repeat(2800) + '\nend',
    );
    state = state.update({ changes: { from: 8, insert: 'x' } }).state;
    const indexes = [
      state.field(referenceState).index,
      state.field(footnoteState).index,
      state.field(outlineState).index,
      state.field(mathState).index,
      state.field(diagramState).index,
    ];
    for (const index of indexes) expect(index.scannedRanges).toEqual([{ from: 0, to: 13 }]);
    oracle(state);
  });
  it('can localize a nested item only while every enclosing list boundary agrees', () => {
    const old = stateFor('- outer\n  - inner text\n  - sibling\n- last\n\nend'),
      from = old.doc.toString().indexOf('inner') + 2;
    const transaction = old.update({ changes: { from, insert: 'x' } }),
      next = transaction.state;
    expect(
      changedSemanticRanges(
        old.doc,
        syntaxTree(old),
        next.doc,
        syntaxTree(next),
        transaction.changes,
        true,
      ),
    ).toEqual([{ from: 8, to: 23 }]);
    oracle(next);
  });
  it.each([
    ['- plain text\n- next\n\nend', 4, '\n'],
    ['- plain text\n- next\n\nend', 4, '*'],
    ['- plain text\n- next\n\nend', 4, ' '],
    ['> - plain text\n> - next\n\nend', 8, 'x'],
    ['[^n]: intro\n\n    - plain text\n    - next\n\nend', 23, 'x'],
  ] as const)(
    'keeps complete-root fallback for structural or context-sensitive edits: %s',
    (source, from, insert) => {
      const old = stateFor(source),
        transaction = old.update({ changes: { from, insert } }),
        next = transaction.state;
      expect(
        changedSemanticRanges(
          old.doc,
          syntaxTree(old),
          next.doc,
          syntaxTree(next),
          transaction.changes,
          true,
        ),
      ).toEqual(
        changedSemanticRanges(
          old.doc,
          syntaxTree(old),
          next.doc,
          syntaxTree(next),
          transaction.changes,
        ),
      );
      oracle(complete(next));
    },
  );
  it('requires a complete fixed-grammar proof before narrowing a range', () => {
    const old = stateFor('- plain text\n- next\n\nend'),
      transaction = old.update({ changes: { from: 5, insert: 'x' } }),
      next = transaction.state;
    expect(
      changedSemanticRanges(
        old.doc,
        syntaxTree(old),
        next.doc,
        syntaxTree(next),
        transaction.changes,
      ),
    ).toEqual([{ from: 0, to: 20 }]);
    expect(
      changedSemanticRanges(
        old.doc,
        syntaxTree(old),
        next.doc,
        syntaxTree(next),
        transaction.changes,
        true,
      ),
    ).toEqual([{ from: 0, to: 13 }]);
  });
  it('matches fresh indexes across 900 seeded word, delimiter, container and UTF-16 edits', () => {
    let state = stateFor(
        '# Remote [title][id]\n\n[id]: https://example.test\n\n[^n]: note\n\n- bench seed [text][id] [^n] $x$\n  - nested [other][id]\n- sibling\n\n> [!NOTE]\n> text\n\n```mermaid\nflowchart TD\nA-->B\n```\n\nend',
      ),
      seed = 0x5cba56;
    const inserts = ['x', 'A', '9', '', '\n', ' ', '-', '>', '`', '[', '$', '😀'];
    for (let index = 0; index < 900; index++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const from = seed % (state.doc.length + 1),
        to = Math.min(state.doc.length, from + ((seed >>> 11) % 3));
      state = complete(
        state.update({ changes: { from, to, insert: inserts[index % inserts.length]! } }).state,
      );
      oracle(state);
    }
  });
});
