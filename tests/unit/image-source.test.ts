import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, Text } from '@codemirror/state';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { imageSource } from '../../src/shared/markdown/image-source';
import { buildReferenceIndex } from '../../src/shared/markdown/references';
import { renderDecisions } from '../../src/renderer/editor/live-preview/decisions';
import {
  livePreview,
  previewState,
  reconcilePreview,
  setPreviewComposing,
} from '../../src/renderer/editor/live-preview/runtime';

const parser = createMarkdownSupport().language.parser;
function parse(source: string) {
  const doc = Text.of(source.split('\n')),
    tree = parser.parse(source),
    refs = buildReferenceIndex(doc, tree);
  const images: ReturnType<typeof imageSource>[] = [];
  tree.iterate({
    enter(ref) {
      if (ref.name === 'Image') {
        images.push(imageSource(doc, ref.node, refs));
        return false;
      }
    },
  });
  return { doc, tree, refs, images };
}
const decisions = (source: string, anchor = source.length) => {
  const { doc, tree } = parse(source);
  return renderDecisions(doc, tree, EditorSelection.single(anchor), { sourceMode: false });
};
describe('parser-owned Markdown image source semantics', () => {
  it.each([
    ['![alt](pic.png)', 'pic.png', 'alt'],
    ['![](pic.png)', 'pic.png', ''],
    ['![甲😀](<assets/a b.svg> "T")', 'assets/a b.svg', '甲😀'],
    ['![**bold** and *em*](x)', 'x', 'bold and em'],
    ['![`code*` &amp; \\*](a\\(b\\).svg)', 'a(b).svg', 'code* & *'],
    ['![a <b>bold</b>](x)', 'x', 'a bold'],
    ['![a [link](https://example.invalid)](x)', 'x', 'a link'],
    ['![outer ![inner](y)](x)', 'x', 'outer inner'],
    ['![a\nb](x)', 'x', 'a b'],
    ['![` code  `](x)', 'x', 'code '],
    ['![`   `](x)', 'x', '   '],
    ['![` \u00a0 `](x)', 'x', '\u00a0'],
    ['![`` `a` ``](x)', 'x', '`a`'],
    ['![empty]()', '', 'empty'],
    ['![x](data:image/svg+xml,%3Csvg%3E%3C/svg%3E)', 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E', 'x'],
  ])('derives %s without changing source', (raw, target, alt) => {
    const source = raw + '\n\nend',
      { doc, images } = parse(source);
    expect(images[0]).toMatchObject({ from: 0, to: raw.length, source: target, alt });
    expect(doc.toString()).toBe(source);
    expect(decisions(source).inlineWidgets[0]).toMatchObject({
      kind: 'image',
      text: alt,
      image: { source: target },
    });
  });
  it.each(['![alt][id]', '![id][]', '![id]', '![][id]'])(
    'resolves %s through shared reference definitions',
    (raw) => {
      const { images, refs } = parse(raw + '\n\n[ID]: /a&amp;b.svg "title"');
      expect(images[0]).toMatchObject({ source: '/a&b.svg', title: 'title', reference: 'id' });
      expect(refs.dependents(new Set(['id']))).toEqual([{ from: 0, to: raw.length }]);
    },
  );
  it('uses full Unicode folding and first definition, leaving undefined images as literal source', () => {
    const { images } = parse('![甲][Straße] ![missing]\n\n[STRASSE]: a.svg\n[strasse]: b.svg');
    expect(images).toEqual([expect.objectContaining({ source: 'a.svg' }), undefined]);
    expect(decisions('![missing]\n\nend').inlineWidgets).toEqual([]);
  });
  it('keeps exact UTF-16 source and atomically reveals the complete image at every boundary', () => {
    const raw = '![甲😀 **alt**](a.svg "T")',
      source = '😀 ' + raw + '\n\nend';
    const { images } = parse(source);
    expect(images[0]).toMatchObject({ from: 3, to: 3 + raw.length, alt: '甲😀 alt', title: 'T' });
    for (const anchor of [3, 7, 3 + raw.length])
      expect(decisions(source, anchor).inlineWidgets).toEqual([]);
    expect(decisions(source, 2).inlineWidgets).toHaveLength(1);
  });
  it.each([
    '# ![A](x)\n\nend',
    '> ![A](x)\n\nend',
    '- ![A](x)\n\nend',
    '| A |\n| - |\n| ![A](x) |\n\nend',
  ])('uses the same image run in structural containers', (source) => {
    const result = decisions(source);
    const runs = result.blockWidgets.flatMap((block) =>
      block.table
        ? block.table.rows.flatMap((row) => row.cells.flatMap((cell) => cell.runs))
        : block.lines.flatMap((line) => line.runs),
    );
    expect(runs.filter((run) => run.image)).toEqual([
      expect.objectContaining({ text: 'A', atomic: true, image: { source: 'x' } }),
    ]);
    expect(result.inlineWidgets).toEqual([]);
  });
  it.each(['`![a](x)`', '```\n![a](x)\n```', '<!-- ![a](x) -->', '<div>![a](x)</div>'])(
    'does not render images in protected source %s',
    (raw) => {
      expect(
        decisions(raw + '\n\nend').inlineWidgets.some((widget) => widget.kind === 'image'),
      ).toBe(false);
    },
  );
  it('does not infer unparsed images or definitions', () => {
    const source = '![A][id]\n\n[id]: x\n\nend',
      { doc, tree } = parse(source);
    expect(
      renderDecisions(doc, tree, EditorSelection.single(source.length), {
        sourceMode: false,
        parsedTo: 9,
      }).inlineWidgets,
    ).toEqual([]);
  });
  it('strips only parser-owned quote and footnote prefixes from multiline alt text', () => {
    expect(parse('> ![a\n> **b**](x)').images[0]?.alt).toBe('a b');
    expect(parse('[^n]: ![a\n    **b**](x)').images[0]?.alt).toBe('a b');
  });
  it('retains structural blocks whose only content is an image with empty alt', () => {
    for (const prefix of ['# ', '> ', '- ', '- [ ] ']) {
      const result = decisions(`${prefix}![](x)\n\nend`);
      expect(result.blockWidgets).toHaveLength(1);
      expect(result.blockWidgets[0].lines[0].runs[0]).toMatchObject({
        text: '',
        image: { source: 'x' },
      });
    }
  });
  it('keeps typography away from the image atom and its alt text', () => {
    const source = 'before "q" !["alt" -- ...](x) "after"\n\nend',
      { doc, tree } = parse(source);
    const result = renderDecisions(doc, tree, EditorSelection.single(source.length), {
      sourceMode: false,
      typography: 'render',
    });
    expect(result.inlineWidgets.find((widget) => widget.kind === 'image')?.text).toBe(
      '"alt" -- ...',
    );
    const range = parse(source).images[0]!;
    expect(
      result.inlineWidgets
        .filter((widget) => widget.kind === 'typography')
        .every((widget) => widget.to <= range.from || widget.from >= range.to),
    ).toBe(true);
  });
  it('matches independent full projection after 400 source, boundary and selection changes', () => {
    let source =
      '![甲😀](a.svg)\n\n# ![H][id]\n\n| A |\n| - |\n| ![C][id] |\n\n[id]: b.svg "T"\n\nend';
    let state = EditorState.create({
      doc: source,
      selection: { anchor: source.length },
      extensions: [createMarkdownSupport(), livePreview()],
    });
    let seed = 52731;
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % limit;
    };
    for (let step = 0; step < 400; step++) {
      const from = random(source.length + 1),
        to = Math.min(source.length, from + random(3)),
        insert = ['x', ' ', '\n', '![a](x)', '[', ']', '(', ')', 'a.svg', '😀'][random(10)];
      source = source.slice(0, from) + insert + source.slice(to);
      state = state.update({
        changes: { from, to, insert },
        selection: EditorSelection.single(random(source.length + 1)),
      }).state;
      expect(state.doc.toString()).toBe(source);
      expect(state.field(previewState).decisions, `image increment ${step}`).toEqual(
        renderDecisions(state.doc, parser.parse(source), state.selection, { sourceMode: false }),
      );
    }
  });
  it('refreshes distant image source keys on definition edits and freezes mapped image atoms during composition', () => {
    const source = '![A][id]\n\n# ![B][id]\n\n[id]: x\n\nend';
    let state = EditorState.create({
      doc: source,
      selection: { anchor: source.length },
      extensions: [createMarkdownSupport(), livePreview()],
    });
    const snapshot = () => state.field(previewState).decisions;
    const before = snapshot();
    state = state.update({ effects: setPreviewComposing.of(true) }).state;
    state = state.update({
      changes: { from: source.indexOf(': x') + 2, to: source.indexOf(': x') + 3, insert: 'y' },
    }).state;
    expect(snapshot().inlineWidgets[0].image?.source).toBe('x');
    expect(snapshot().blockWidgets[0].key).toBe(before.blockWidgets[0].key);
    state = state.update({
      effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)],
    }).state;
    expect(snapshot().inlineWidgets[0].image?.source).toBe('y');
    expect(snapshot().blockWidgets[0].lines[0].runs[0].image?.source).toBe('y');
    expect(snapshot().blockWidgets[0].key).not.toBe(before.blockWidgets[0].key);
  });
  it('tracks nested references that change the plain alt of a direct outer image', () => {
    const source = '![outer ![inner][id]](x)\n\n[id]: y\n\nend';
    let state = EditorState.create({
      doc: source,
      selection: { anchor: source.length },
      extensions: [createMarkdownSupport(), livePreview()],
    });
    expect(state.field(previewState).decisions.inlineWidgets[0].text).toBe('outer inner');
    const from = source.indexOf('[id]:');
    state = state.update({
      changes: { from, to: from + '[id]: y'.length, insert: 'ordinary text' },
    }).state;
    const freshSource = state.doc.toString();
    expect(state.field(previewState).decisions).toEqual(decisions(freshSource));
    expect(state.field(previewState).decisions.inlineWidgets[0].text).toBe('outer ![inner][id]');
  });
});
