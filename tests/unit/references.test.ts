import { describe, expect, it, vi } from 'vitest';
import MarkdownIt from 'markdown-it';
import { ensureSyntaxTree } from '@codemirror/language';
import { inlineSemanticSpans, projectInline } from '../../src/shared/markdown/inline-projection';
import { EditorSelection, EditorState, Text } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { referenceState } from '../../src/renderer/editor/reference-state';
import { referenceTarget } from '../../src/renderer/editor/link-navigation';
import {
  buildReferenceIndex,
  updateReferenceIndex,
  changedReferenceLabels,
  normalizeReferenceLabel,
  decodeLinkText,
  logicalReferenceText,
  type ReferenceIndex,
} from '../../src/shared/markdown/references';
import { renderDecisions } from '../../src/renderer/editor/live-preview/decisions';
import {
  livePreview,
  previewState,
  setSourceMode,
  setPreviewComposing,
  reconcilePreview,
} from '../../src/renderer/editor/live-preview/runtime';

const parser = createMarkdownSupport().language.parser;
function parse(source: string) {
  const doc = Text.of(source.split('\n')),
    tree = parser.parse(source);
  return { doc, tree, index: buildReferenceIndex(doc, tree) };
}
function stateFor(source: string, anchor = source.length) {
  return EditorState.create({
    doc: source,
    selection: { anchor },
    extensions: [createMarkdownSupport(), livePreview()],
  });
}
function snapshot(index: ReferenceIndex) {
  const uses = [];
  for (const cursor = index.uses.iter(); cursor.value; cursor.next())
    uses.push(index.useAt(cursor.from));
  return { definitions: [...index.lookup.values()], uses };
}
function fresh(state: EditorState) {
  return renderDecisions(state.doc, parser.parse(state.doc.sliceString(0)), state.selection, {
    sourceMode: state.field(previewState).sourceMode,
  });
}

describe('source reference definitions and cross-block dependencies', () => {
  it.each([
    '[x][id]\n\n[id]: /u',
    '[id][] [id]\n\n[id]: /u "title"',
    '[**甲😀**][id]\n\n[id]: /u',
    '[x][missing]\n\n[x]: /u',
    '[x][ ]\n\n[x]: /u',
    '[out [in]][outer]\n\n[outer]: /outer',
    '[out [in]][outer]\n\n[in]: /inner\n[outer]: /outer',
    '[out [in][inner]][outer]\n\n[inner]: /inner\n[outer]: /outer',
    '[out [in](https://example.invalid)][outer]\n\n[outer]: /outer',
    '[Straße][]\n\n[STRASSE]: /u',
    '[x][a&amp;]\n\n[a&amp;]: /u?x=1&amp;y=2',
    '[x][id]\n\n[id]: /first\n[id]: /second',
    '[out [in](bad space)][outer]\n\n[outer]: /outer',
    '> [x][two words]\n>\n> [two\n> words]: /u',
    '> [x][id]\n>\n> [id]: /u "first\n> second"',
    '- [x][two words]\n\n  [two\n  words]: /u',
    '[out [in](bad space)][outer]\n\n[in]: /inner\n[outer]: /outer',
    '[out [in](a(b)c)][outer]\n\n[outer]: /outer',
    '[out [in](<a b> "T")][outer]\n\n[outer]: /outer',
    '[out [in](a "T) x")][outer]\n\n[outer]: /outer',
    '[x][a\\*]\n\n[a\\*]: /u',
    '[x][a&b]\n\n[a&amp;b]: /u',
    '> [two\n> words][]\n>\n> [two words]: /u',
    '> > [x][id]\n> >\n> > [id]: /u "first\n> >   second"',
  ])('matches renderer reference semantics without changing source: %s', (source) => {
    const renderer = new MarkdownIt({ html: false, linkify: false, typographer: false });
    const expected: Array<{ text: string; href: string; title?: string }> = [];
    for (const block of renderer.parse(source, {})) {
      let active: (typeof expected)[number] | undefined;
      for (const token of block.children ?? []) {
        if (token.type === 'link_open')
          active = {
            text: '',
            href: String(token.attrGet('href') ?? ''),
            ...(token.attrGet('title') === null ? {} : { title: String(token.attrGet('title')) }),
          };
        else if (token.type === 'link_close' && active) {
          expected.push(active);
          active = undefined;
        } else if (active && ['text', 'code_inline'].includes(token.type))
          active.text += token.content;
        else if (active && ['softbreak', 'hardbreak'].includes(token.type)) active.text += '\n';
      }
    }
    const { doc, tree, index } = parse(source);
    const decisions = projectInline(inlineSemanticSpans(doc, tree.topNode, doc.length, index));
    const actual = decisions.styleMarks
      .filter((mark) => mark.style === 'link')
      .map((mark) => {
        const inlines =
          renderer.parseInline(logicalReferenceText(doc, tree.topNode, mark), {})[0]?.children ??
          [];
        return {
          text: inlines
            .map((token) =>
              ['text', 'code_inline'].includes(token.type)
                ? token.content
                : ['softbreak', 'hardbreak'].includes(token.type)
                  ? '\n'
                  : '',
            )
            .join(''),
          href: renderer.normalizeLink(mark.href!),
          ...(mark.title === undefined ? {} : { title: mark.title }),
        };
      });
    expect(actual).toEqual(expected);
    expect(doc.sliceString(0)).toBe(source);
  });
  it.each([
    ['  A\t B\r\nC ', 'a b c'],
    ['Straße', 'strasse'],
    ['ẞ', 'ss'],
    ['Σςσ', 'σσσ'],
    ['K', 'k'],
    ['İ', 'i\u0307'],
    ['I', 'i'],
    ['ı', 'ı'],
    ['Ꭰꭰ', 'ᎠᎠ'],
    ['甲😀', '甲😀'],
    ['A\u00a0B', 'a\u00a0b'],
    ['A\u030a', 'a\u030a'],
    ['&AMP;', '&amp;'],
    ['a\\*', 'a\\*'],
  ])('normalizes only label case and ASCII whitespace: %s', (source, expected) => {
    expect(normalizeReferenceLabel(source)).toBe(expected);
  });

  it.each([
    ['a\\(b\\) &amp; &#x1F600;', 'a(b) & 😀'],
    ['\\&amp;', '&amp;'],
    ['&amp;lt;', '&lt;'],
    ['a\\q', 'a\\q'],
    ['&unknown;', '&unknown;'],
    ['&quot; onload=&quot;x', '" onload="x'],
    ['&#0;', '�'],
  ])('decodes URL/title source once: %s', (source, expected) => {
    expect(decodeLinkText(source)).toBe(expected);
  });

  it('resolves full, collapsed and shortcut references against the first matching definition', () => {
    const source =
      'A [**甲😀**][ID] [id][] [id]\n\n[id]: <https://example.invalid/a?x=1&amp;y=2> "T &amp; \\"Q\\""\n[id]: /second';
    const { doc, tree, index } = parse(source);
    const first = index.definition('id')!;
    expect(first).toMatchObject({
      from: source.indexOf('[id]:'),
      href: 'https://example.invalid/a?x=1&y=2',
      title: 'T & "Q"',
    });
    expect(snapshot(index).uses.map((use) => use?.form)).toEqual(['full', 'collapsed', 'shortcut']);
    const result = renderDecisions(doc, tree, EditorSelection.single(source.length), {
      sourceMode: false,
    });
    const links = result.styleMarks.filter((mark) => mark.style === 'link');
    expect(
      links.map((mark) => [doc.sliceString(mark.from, mark.to), mark.reference, mark.href]),
    ).toEqual([
      ['**甲😀**', 'id', first.href],
      ['id', 'id', first.href],
      ['id', 'id', first.href],
    ]);
    expect(result.styleMarks.some((mark) => mark.style === 'strong')).toBe(true);
  });

  it('keeps missing, whitespace-only and protected candidates from becoming links and indexes image dependencies', () => {
    const source =
      '[missing] [a][ ] ` [a] ` <!-- [a] --> ![a][a]\n\n```\n[a]: /code\n```\n\n[a]: /real\n\nend';
    const { doc, tree, index } = parse(source);
    expect(index.definition('a')?.href).toBe('/real');
    expect(
      snapshot(index).uses.map((use) => use && [source.slice(use.from, use.to), use.label]),
    ).toEqual([
      ['[missing]', 'missing'],
      ['![a][a]', 'a'],
    ]);
    expect(
      renderDecisions(doc, tree, EditorSelection.single(source.length), {
        sourceMode: false,
      }).styleMarks.filter((mark) => mark.style === 'link'),
    ).toEqual([]);
  });

  it('matches labels literally before case folding rather than decoding entities or escapes', () => {
    const { index } = parse('[a&amp;]\n\n[a&]: /plain\n[a&amp;]: /entity\n[a\\*]: /escaped');
    expect(index.definition('a&amp;')?.href).toBe('/entity');
    expect(index.definition('a&')?.href).toBe('/plain');
    expect(index.definition('a\\*')?.href).toBe('/escaped');
  });

  it('does not accept unparsed definition suffixes, then resolves after a complete parse', () => {
    const { doc, tree } = parse('[x][id]\n\n[id]: /u');
    expect(buildReferenceIndex(doc, tree, 8).lookup.size).toBe(0);
    expect(buildReferenceIndex(doc, tree).definition('id')?.href).toBe('/u');
  });

  it('reindexes only neighboring complete blocks for ordinary edits and maps untouched definitions', () => {
    const source =
      '[first][id]\n\n' +
      Array.from({ length: 100 }, (_, i) => `paragraph ${i}\n\n`).join('') +
      '[id]: /u';
    const before = parse(source);
    const position = source.indexOf('paragraph 50') + 10;
    const transaction = EditorState.create({ doc: source }).update({
      changes: { from: position, insert: 'x' },
    });
    const doc = transaction.state.doc,
      tree = parser.parse(doc.sliceString(0));
    const index = updateReferenceIndex(
      before.index,
      before.doc,
      before.tree,
      doc,
      tree,
      transaction.changes,
      doc.length,
    );
    expect(snapshot(index)).toEqual(snapshot(buildReferenceIndex(doc, tree)));
    expect(index.scannedRanges.every((range) => range.to - range.from < 100)).toBe(true);
    expect(index.definition('id')?.from).toBe(before.index.definition('id')!.from + 1);
    expect(changedReferenceLabels(before.index, index).size).toBe(0);
  });

  it('refreshes far-away paragraph, heading, task and table uses when a definition changes', () => {
    const source =
      '[body][id]\n\n# [heading][id]\n\n- [ ] [task][id]\n\n| A |\n| - |\n| [cell][id] |\n\nend\n\n[id]: /first "title"';
    let state = stateFor(source);
    const previous = state.field(previewState).decisions;
    const at = source.indexOf('/first');
    state = state.update({ changes: { from: at, to: at + 6, insert: '/next' } }).state;
    expect(state.field(referenceState).changedUses).toHaveLength(4);
    expect(state.field(previewState).decisions).toEqual(fresh(state));
    expect(
      state.field(previewState).decisions.styleMarks.find((mark) => mark.reference)?.href,
    ).toBe('/next');
    const beforeKeys = previous.blockWidgets.map((widget) => widget.key);
    expect(
      state
        .field(previewState)
        .decisions.blockWidgets.every((widget, i) => widget.key !== beforeKeys[i]),
    ).toBe(true);
  });

  it('handles definition insertion, duplicate winner changes, removal and title-only changes', () => {
    let state = stateFor('[a][id]\n\nend');
    for (const text of ['\n\n[id]: /one "T"', '\n[id]: /two'])
      state = state.update({ changes: { from: state.doc.length, insert: text } }).state;
    expect(state.field(referenceState).index.definition('id')?.href).toBe('/one');
    let source = state.doc.sliceString(0),
      from = source.indexOf('[id]:');
    state = state.update({ changes: { from, to: source.indexOf('\n', from) + 1 } }).state;
    expect(state.field(referenceState).index.definition('id')?.href).toBe('/two');
    expect(state.field(previewState).decisions).toEqual(fresh(state));
    state = state.update({ changes: { from: state.doc.length, insert: ' "changed"' } }).state;
    expect(
      state.field(previewState).decisions.styleMarks.find((mark) => mark.reference)?.title,
    ).toBe('changed');
    source = state.doc.sliceString(0);
    from = source.indexOf('[id]:');
    state = state.update({ changes: { from, to: state.doc.length } }).state;
    expect(
      state.field(previewState).decisions.styleMarks.filter((mark) => mark.style === 'link'),
    ).toEqual([]);
  });

  it('maps navigation targets and preserves the document/selection through both source modes', () => {
    const source = '[x][id]\n\n[id]: /u\n\nend';
    let state = stateFor(source, 2);
    expect(referenceTarget(state)).toBe(source.indexOf('[id]:'));
    state = state.update({ changes: { from: 0, insert: 'prefix ' } }).state;
    expect(referenceTarget(state)).toBe(source.indexOf('[id]:') + 7);
    const selection = state.selection.toJSON(),
      doc = state.doc;
    state = state.update({ effects: setSourceMode.of(true) }).state;
    expect(state.doc).toBe(doc);
    expect(referenceTarget(state)).toBe(source.indexOf('[id]:') + 7);
    state = state.update({ effects: setSourceMode.of(false) }).state;
    expect(state.selection.toJSON()).toEqual(selection);
    expect(state.field(previewState).decisions).toEqual(fresh(state));
  });

  it('keeps reference decoration identity frozen during composition and reconciles changed definitions', () => {
    const source = '[x][id]\n\n[id]: /old\n\nend';
    let state = stateFor(source).update({ effects: setPreviewComposing.of(true) }).state;
    const from = source.indexOf('/old');
    state = state.update({ changes: { from, to: from + 4, insert: '/new' } }).state;
    expect(
      state.field(previewState).decisions.styleMarks.find((mark) => mark.reference)?.href,
    ).toBe('/old');
    state = state.update({
      effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)],
    }).state;
    expect(state.field(previewState).decisions).toEqual(fresh(state));
    expect(
      state.field(previewState).decisions.styleMarks.find((mark) => mark.reference)?.href,
    ).toBe('/new');
  });

  it('matches fresh reference and presentation oracles through 500 seeded boundary edits', () => {
    let state = stateFor('[a][id]\n\n# [b][id]\n\n- [c][id]\n\n[id]: /u "T"\n\nend');
    let random = 77;
    for (let i = 0; i < 500; i++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const from = random % (state.doc.length + 1);
      state = state.update({
        changes: {
          from,
          to: Math.min(state.doc.length, from + (i % 3 === 0 ? 1 : 0)),
          insert: ['[', ']', ':', '\n', ' ', '`', '*', 'id', '/', '甲'][i % 10]!,
        },
      }).state;
      const partial = state.field(referenceState);
      expect(snapshot(partial.index), `parsed prefix ${i}`).toEqual(
        snapshot(buildReferenceIndex(state.doc, partial.tree, partial.parsedTo)),
      );
      expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
      state = state.update({}).state;
      const tree = parser.parse(state.doc.sliceString(0));
      expect(snapshot(state.field(referenceState).index), `index edit ${i}`).toEqual(
        snapshot(buildReferenceIndex(state.doc, tree)),
      );
      expect(state.field(previewState).decisions, `presentation edit ${i}`).toEqual(fresh(state));
    }
  });

  it('does not serialize Text while updating the reference field', () => {
    let state = stateFor('[x][id]\n\n[id]: /u\n\nend');
    const spy = vi.spyOn(state.doc, 'toString').mockImplementation(() => {
      throw new Error('No Text serialization');
    });
    try {
      state = state.update({ changes: { from: 0, insert: 'a' } }).state;
      expect(state.field(referenceState).index.definition('id')?.href).toBe('/u');
      expect(syntaxTree(state).length).toBe(state.doc.length);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['Link', 'LinkEnd', 'ReferenceEnd'])('respects explicit parser removal: %s', (name) => {
    const source = '[out [in]][outer]';
    const configured = createMarkdownSupport({ extensions: { remove: [name] } }).language.parser;
    const output = configured.parse(source).toString();
    if (name === 'Link' || name === 'LinkEnd') expect(output).not.toContain('Link(');
    else
      expect(output).toBe('Document(Paragraph(Link(LinkMark,LinkMark),Link(LinkMark,LinkMark)))');
  });
});
