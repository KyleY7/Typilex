import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import {
  buildDocumentOutline,
  updateDocumentOutline,
} from '../../src/shared/markdown/document-outline';
import { buildReferenceIndex } from '../../src/shared/markdown/references';
import { outlineState } from '../../src/renderer/editor/outline-state';
import {
  livePreview,
  previewState,
  setPreviewComposing,
  reconcilePreview,
  setSourceMode,
} from '../../src/renderer/editor/live-preview/runtime';
import { renderDecisions } from '../../src/renderer/editor/live-preview/decisions';
import { metadataFields, metadataSummary } from '../../src/shared/markdown/metadata';

const parser = createMarkdownSupport().language.parser;
function stateFor(source: string) {
  return EditorState.create({
    doc: source,
    selection: { anchor: source.length },
    extensions: [createMarkdownSupport(), livePreview()],
  });
}
function outline(source: string) {
  const state = EditorState.create({ doc: source });
  return buildDocumentOutline(state.doc, parser.parse(source));
}
function metadata(source: string) {
  const state = EditorState.create({ doc: source }),
    node = parser.parse(source).topNode.getChild('Frontmatter');
  if (!node) throw new Error('Missing metadata node');
  return metadataSummary(state.doc, node);
}
describe('document outline and metadata', () => {
  it('keeps custom metadata beyond the preview limit, comments, exact integers and inert keys', () => {
    const raw = [
      '---',
      '# retained',
      'title: 原始标题',
      'typora-copy-images-to: ./assets',
      ...Array.from({ length: 14 }, (_, i) => 'tag' + i + ': true'),
      'custom: {large: 9007199254740993, tags: [中文, text]}',
      '__proto__: {polluted: true}',
      '...',
    ].join('\n');
    const state = stateFor(raw + '\n\n正文');
    const node = parser.parse(raw).topNode.firstChild!;
    const { fields, summary, raw: source } = metadataFields(state.doc, node);
    expect(source).toBe(raw);
    expect(summary.entries).toHaveLength(12);
    expect(summary.title).toBe('原始标题');
    expect(summary.copyImagesTo).toBe('./assets');
    const custom = fields.get('custom') as Map<string, unknown>;
    expect(custom.get('large')).toBe(9007199254740993n);
    expect(custom.get('tags')).toEqual(['中文', 'text']);
    expect(fields.get('__proto__')).toBeInstanceOf(Map);
    expect({}).not.toHaveProperty('polluted');
    expect(metadataSummary(state.doc, node)).toBe(summary);
    expect(() => JSON.stringify(summary)).not.toThrow();
  });
  it('excludes Setext continuation prefixes and normalizes padded code only in derived labels', () => {
    const source =
      '> Quoted heading\n> ===\n\n- Listed heading\n  ---\n\n# before` x `after\n\n# before`   `after';
    expect(outline(source).entries).toEqual([
      { level: 1, text: 'Quoted heading', anchor: 'quoted-heading' },
      { level: 2, text: 'Listed heading', anchor: 'listed-heading' },
      { level: 1, text: 'beforexafter', anchor: 'beforexafter' },
      { level: 1, text: 'before after', anchor: 'before-after' },
    ]);
    const state = stateFor(source),
      before = state.doc;
    expect(state.field(outlineState).index.entries).toEqual(outline(source).entries);
    expect(state.doc).toBe(before);
    expect(state.doc.toString()).toBe(source);
  });
  it('creates deterministic, unique anchors including slug collisions and empty labels', () => {
    const source = '# Hello\n\n# Hello\n\n# Hello-1\n\n# Hello\n\n# !!!\n\n# section\n\n# 中文 😀';
    const index = outline(source);
    expect(index.headings.map((heading) => heading.anchor)).toEqual([
      'hello',
      'hello-1',
      'hello-1-1',
      'hello-2',
      'section',
      'section-1',
      '中文-',
    ]);
    expect(new Set(index.headings.map((heading) => heading.anchor)).size).toBe(7);
    expect(outline(source).headings).toEqual(index.headings);
  });
  it('derives plain visible labels using shared formatting, entities, image alt and escapes', () => {
    const source =
      '# **Bold** &amp; [link](/u) `code` <u>under</u> ![A *alt*](/img) \\* <!--secret-->[^n] #\n\n[^n]: note';
    expect(outline(source).entries).toEqual([
      { level: 1, text: 'Bold & link code under A alt *', anchor: 'bold--link-code-under-a-alt-' },
    ]);
  });
  it('includes nested headings and setext, excludes metadata, code and footnote headings', () => {
    const source =
      '---\n# metadata\n---\n\n> ## Quote\n\n- ### List\n\nSetext\n======\n\n```\n# code\n```\n\n[^n]: # note\n\nend';
    expect(outline(source).entries.map(({ level, text }) => ({ level, text }))).toEqual([
      { level: 2, text: 'Quote' },
      { level: 3, text: 'List' },
      { level: 1, text: 'Setext' },
    ]);
  });
  it('decodes fragments once and rejects malformed, external or nonexistent targets', () => {
    const source = '# 中文\n\n# A%20B\n\n# A B',
      index = outline(source);
    expect(index.target('#%E4%B8%AD%E6%96%87')?.from).toBe(0);
    expect(index.target('#a20b')?.text).toBe('A%20B');
    expect(index.target('#a-b')?.text).toBe('A B');
    for (const fragment of ['#%ZZ', '#%2561-b', '#A-b', 'https://x/#a-b', '#missing', '#'])
      expect(index.target(fragment)).toBeUndefined();
  });
  it('maps unrelated body edits without rescanning or renaming later headings', () => {
    const source = '# A\n\nbody\n\n# A\n\n[toc]',
      state = EditorState.create({ doc: source }),
      tree = parser.parse(source),
      index = buildDocumentOutline(state.doc, tree);
    const transaction = state.update({ changes: { from: 7, insert: 'new ' } }),
      next = transaction.state.doc,
      nextTree = parser.parse(next.toString());
    const updated = updateDocumentOutline(
      index,
      state.doc,
      tree,
      next,
      nextTree,
      transaction.changes,
      next.length,
      buildReferenceIndex(next, nextTree),
    );
    expect(updated.entries).toEqual(index.entries);
    expect(updated.headings[1]!.from).toBe(index.headings[1]!.from + 4);
    expect(
      updated.scannedRanges.every(
        (range) => range.from > updated.headings[0]!.to && range.to < updated.headings[1]!.from,
      ),
    ).toBe(true);
  });
  it('updates remote directory entries after a heading edit, keeps source and one undo boundaries untouched', () => {
    const source = '[toc]\n\n# First\n\n# First\n\nend';
    let state = stateFor(source);
    expect(
      state
        .field(previewState)
        .decisions.blockWidgets.find((item) => item.kind === 'toc')
        ?.directory?.entries.map((item) => item.anchor),
    ).toEqual(['first', 'first-1']);
    state = state.update({
      changes: {
        from: source.lastIndexOf('First'),
        to: source.lastIndexOf('First') + 5,
        insert: 'Last',
      },
    }).state;
    expect(
      state
        .field(previewState)
        .decisions.blockWidgets.find((item) => item.kind === 'toc')
        ?.directory?.entries.map((item) => item.anchor),
    ).toEqual(['first', 'last']);
    expect(state.doc.toString()).toBe(source.replace('# First\n\nend', '# Last\n\nend'));
  });
  it.each(['metadata', 'toc'] as const)(
    'reveals the complete %s unit even with simple-block reveal disabled',
    (kind) => {
      const source = '---\ntitle: hi\n---\n\n[toc]\n\n# H\n\nend';
      let state = stateFor(source);
      const item = state
        .field(previewState)
        .decisions.blockWidgets.find((item) => item.kind === kind)!;
      state = state.update({ selection: { anchor: item.from + 1 } }).state;
      expect(
        renderDecisions(state.doc, parser.parse(source), state.selection, {
          sourceMode: false,
          revealFocusedBlocks: false,
        }).blockWidgets.some((item) => item.kind === kind),
      ).toBe(false);
    },
  );
  it('splits list/footnote containers around nested directory units without overlapping replacements', () => {
    const source =
        '# Heading\n\n- first\n\n  [toc]\n\n  last\n\n[^n]: start\n\n    [toc]\n\n    last\n\nend',
      state = stateFor(source);
    const blocks = state.field(previewState).decisions.blockWidgets;
    expect(blocks.filter((item) => item.kind === 'toc')).toHaveLength(2);
    for (let i = 1; i < blocks.length; i++)
      expect(blocks[i]!.from).toBeGreaterThanOrEqual(blocks[i - 1]!.to);
  });
  it('freezes directory/metadata presentation during synthetic composition then reconciles live labels', () => {
    const source = '---\ntitle: hi\n---\n\n[toc]\n\n# H\n\nend';
    let state = stateFor(source);
    const before = state.field(previewState).decisions;
    state = state.update({ effects: setPreviewComposing.of(true) }).state;
    state = state.update({ changes: { from: source.indexOf('# H') + 2, insert: 'New ' } }).state;
    expect(
      state.field(previewState).decisions.blockWidgets.find((item) => item.kind === 'toc')
        ?.directory,
    ).toEqual(before.blockWidgets.find((item) => item.kind === 'toc')?.directory);
    state = state.update({
      effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)],
    }).state;
    expect(
      state.field(previewState).decisions.blockWidgets.find((item) => item.kind === 'toc')
        ?.directory?.entries[0]?.text,
    ).toBe('New H');
    state = state.update({ effects: setSourceMode.of(true) }).state;
    expect(state.field(previewState).decisions.blockWidgets).toEqual([]);
  });
  it('retains known/custom metadata as data and bounded summaries without changing source', () => {
    const source =
      '---\ntitle: "Document"\ntypora-copy-images-to: ./assets\ncustom:\n  nested: [one, two]\nyes: yes\nlarge: 9007199254740993\n__proto__: {polluted: true}\n---';
    const result = metadata(source);
    expect(result.title).toBe('Document');
    expect(result.copyImagesTo).toBe('./assets');
    expect(result.count).toBe(6);
    expect(result.entries.find((item) => item.key === 'large')?.value).toBe('9007199254740993');
    expect(result.entries.find((item) => item.key === 'yes')?.value).toBe('yes');
    expect(result.errors).toEqual([]);
    expect({}).not.toHaveProperty('polluted');
  });
  it.each(['title: [unclosed', 'title: a\ntitle: b'])(
    'renders a recoverable error for invalid YAML: %s',
    (body) => {
      expect(metadata(`---\n${body}\n---`).errors.length).toBeGreaterThan(0);
    },
  );
  it('keeps unknown tags inert and safely summarizes cyclic aliases', () => {
    expect(metadata('---\ntitle: !unknown text\n---').warnings.length).toBeGreaterThan(0);
    const result = metadata('---\ncycle: &a [*a]\n---');
    expect(result.entries[0]?.value).toContain('↻');
  });
  it('bounds expanded aliases and reports a failure instead of expanding without limit', () => {
    const body =
      'a: &a [1,2,3,4,5,6,7,8,9,10]\nb: &b [*a,*a,*a,*a,*a,*a,*a,*a,*a,*a]\nc: [*b,*b,*b,*b,*b,*b,*b,*b,*b,*b]';
    expect(metadata(`---\n${body}\n---`).errors.length).toBeGreaterThan(0);
  });
  it('makes truncation explicit while preserving empty/scalar/large metadata behavior', () => {
    expect(metadata('---\n---').count).toBe(0);
    expect(metadata('---\n[one, two]\n---').entries).toEqual([{ key: '值', value: '[one, two]' }]);
    const result = metadata(
      '---\n' + Array.from({ length: 20 }, (_, i) => `field${i}: value`).join('\n') + '\n---',
    );
    expect(result.count).toBe(20);
    expect(result.entries).toHaveLength(12);
  });
  it('matches fresh outlines and preview decisions after 500 seeded edits and public parse completion', () => {
    let state = stateFor(
        '---\ntitle: hi\n---\n\n[toc]\n\n# A\n\n> ## A\n\nbody [x]\n\n[x]: /u\n\n[^n]: # note\n\nend',
      ),
      seed = 0x7a76;
    for (let i = 0; i < 500; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const from = seed % (state.doc.length + 1),
        to = Math.min(state.doc.length, from + ((seed >>> 12) % 3));
      state = state.update({
        changes: {
          from,
          to,
          insert: ['#', '[toc]', '-', '\n', ' ', 'A', '😀', '*', ':', '>'][i % 10]!,
        },
      }).state;
      const current = state.field(outlineState),
        preview = state.field(previewState);
      expect(current.index.headings, `prefix outline ${i}`).toEqual(
        buildDocumentOutline(state.doc, current.tree, current.parsedTo).headings,
      );
      expect(preview.decisions, `prefix preview ${i}`).toEqual(
        renderDecisions(state.doc, preview.tree, state.selection, {
          sourceMode: false,
          parsedTo: preview.parsedTo,
        }),
      );
      expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull();
      state = state.update({}).state;
      expect(state.field(outlineState).index.headings, `complete outline ${i}`).toEqual(
        outline(state.doc.toString()).headings,
      );
      expect(state.field(previewState).decisions, `complete preview ${i}`).toEqual(
        renderDecisions(state.doc, parser.parse(state.doc.toString()), state.selection, {
          sourceMode: false,
        }),
      );
    }
  });
});
