import { describe, expect, it } from 'vitest';
import { EditorSelection, Text } from '@codemirror/state';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import {
  renderDecisions,
  selectionPresentationUnchanged,
} from '../../src/renderer/editor/live-preview/decisions';

const parser = createMarkdownSupport().language.parser;

describe('selection-only presentation dependencies', () => {
  it('proves movement in ordinary text and within a source-active parent is unchanged', () => {
    const source = 'plain **bold *nested* end** tail';
    const doc = Text.of([source]);
    const tree = parser.parse(source);
    const check = (from: number, to: number) =>
      selectionPresentationUnchanged(
        doc,
        tree,
        EditorSelection.single(from),
        EditorSelection.single(to),
        { sourceMode: false },
      );
    expect(check(1, 2)).toBe(true);
    expect(check(source.indexOf('bold'), source.indexOf('nested'))).toBe(true);
    expect(check(1, source.indexOf('bold'))).toBe(false);
    expect(check(source.indexOf('nested'), source.length)).toBe(false);
  });

  it('detects block focus boundaries including inclusive end points and multiple ranges', () => {
    const source = '# Heading\n\nplain\n\n- item\n  - nested\n\nlast';
    const doc = Text.of(source.split('\n'));
    const tree = parser.parse(source);
    const headingEnd = source.indexOf('\n');
    const body = source.indexOf('plain');
    const before = EditorSelection.single(headingEnd);
    const after = EditorSelection.single(body);
    expect(selectionPresentationUnchanged(doc, tree, before, after, { sourceMode: false })).toBe(
      false,
    );
    expect(
      selectionPresentationUnchanged(doc, tree, before, after, {
        sourceMode: false,
        revealFocusedBlocks: false,
      }),
    ).toBe(true);
    const multi = EditorSelection.create([
      EditorSelection.cursor(body),
      EditorSelection.range(source.indexOf('item') + 2, source.indexOf('item')),
    ]);
    expect(selectionPresentationUnchanged(doc, tree, after, multi, { sourceMode: false })).toBe(
      false,
    );
    expect(selectionPresentationUnchanged(doc, tree, after, multi, { sourceMode: true })).toBe(
      true,
    );
  });

  it('every proven reuse equals full rendering for seeded reverse, multiple and partial-tree selections', () => {
    const fixtures = [
      '',
      'plain text',
      '😀中文 **粗体** *斜体* ~~删除~~',
      'a **outer *inner* end** z',
      'a `**literal**` [label](https://example.com/a) tail',
      'a <https://example.com> ![alt](image.png) [ref][id]\n\n[id]: /target',
      '# heading\n\nbody **bold**\n\n---\n\nlast',
      'Title\n===\n\nbody',
      '> quote **bold**\n> another\n\nplain',
      '- item\n  - child\n\n- another\n\nlast',
      '> - nested\n>   # heading\n>   body\n>\n> tail\n\nlast',
      '```js\n# **literal**\n```\n\nlast',
      '- item\n  ```\n  code\n  ```\n\nlast',
      '| A | B |\n| --- | --- |\n| **x** | y |\n\nlast',
      '<div>**source**</div>\n\nlast',
      'unfinished **x\n\nnext [link](\n\n尾',
    ];
    let seed = 0x7135ab;
    const random = (limit: number) => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) % limit;
    };
    let proven = 0;
    for (const source of fixtures) {
      const doc = Text.of(source.split('\n'));
      const tree = parser.parse(source);
      const selection = () =>
        EditorSelection.create(
          Array.from({ length: 1 + random(3) }, () =>
            EditorSelection.range(random(doc.length + 1), random(doc.length + 1)),
          ),
        );
      for (const parsedTo of [0, Math.floor(doc.length / 2), doc.length])
        for (let index = 0; index < 120; index++) {
          const before = selection();
          const after = selection();
          const config = {
            sourceMode: index % 17 === 0,
            revealFocusedBlocks: index % 11 !== 0,
            parsedTo,
          };
          if (!selectionPresentationUnchanged(doc, tree, before, after, config)) continue;
          proven++;
          expect(
            renderDecisions(doc, tree, before, config),
            `${JSON.stringify(source)} at ${parsedTo}`,
          ).toEqual(renderDecisions(doc, tree, after, config));
        }
    }
    expect(proven).toBeGreaterThan(2000);
  });

  it('checks every cursor pair including quote markers and indentation before paragraph nodes', () => {
    for (const source of [
      '> Single line\n\nbody\n\nend',
      '> > nested\n> > continuation\n\nlast',
      '> **bold**\n> tail\n\nlast',
      '- item\n  > quote\n\nlast',
    ]) {
      const doc = Text.of(source.split('\n'));
      const tree = parser.parse(source);
      const config = { sourceMode: false };
      const decisions = Array.from({ length: doc.length + 1 }, (_, position) =>
        renderDecisions(doc, tree, EditorSelection.single(position), config),
      );
      for (let from = 0; from <= doc.length; from++)
        for (let to = 0; to <= doc.length; to++) {
          if (
            selectionPresentationUnchanged(
              doc,
              tree,
              EditorSelection.single(from),
              EditorSelection.single(to),
              config,
            )
          )
            expect(decisions[from], `${JSON.stringify(source)} ${from}→${to}`).toEqual(
              decisions[to],
            );
        }
    }
  });
});
