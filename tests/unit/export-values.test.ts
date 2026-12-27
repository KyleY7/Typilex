import { describe, expect, it } from 'vitest';
import { Text } from '@codemirror/state';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseExportMarkdown } from '../../src/shared/markdown/export-parser';
import { buildExportValues } from '../../src/shared/markdown/export-values';
import { createSourceParser } from '../../src/shared/markdown/source-parser';
import {
  defaultSyntaxOptions,
  syntaxFeatures,
  updateSyntaxOptions,
  type SyntaxOptions,
} from '../../src/shared/markdown/syntax-options';
import {
  defaultFormattingOptions,
  type FormattingOptions,
} from '../../src/shared/markdown/formatting-options';
import { buildFootnoteIndex } from '../../src/shared/markdown/footnotes';
import { buildDocumentOutline, headingText } from '../../src/shared/markdown/document-outline';
import { imageSource } from '../../src/shared/markdown/image-source';
import { buildReferenceIndex } from '../../src/shared/markdown/references';
import { parseLineEndings } from '../../src/shared/eol';
import manifest from '../fixtures/corpus/manifest.json';

const uri = (value: string) => {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
};
function editorValues(
  source: string,
  syntax: SyntaxOptions = defaultSyntaxOptions,
  formatting: Readonly<FormattingOptions> = defaultFormattingOptions,
) {
  const doc = Text.of(source.split('\n')),
    tree = createSourceParser(syntax, formatting).parse(source),
    refs = buildReferenceIndex(doc, tree),
    footnotes = buildFootnoteIndex(doc, tree),
    outline = buildDocumentOutline(doc, tree, doc.length, refs);
  const definitions = [],
    uses = [],
    images: Array<{ source: string; alt: string; title?: string }> = [];
  const definitionIds = new Map<number, number>(),
    useIds = new Map<number, number>();
  for (const cursor = footnotes.definitions.iter(); cursor.value; cursor.next()) {
    const definition = footnotes.definitionAt(cursor.from)!;
    definitionIds.set(cursor.from, definitions.length);
    definitions.push({
      label: definition.label,
      sourceLabel: definition.sourceLabel,
      hasContent: definition.hasContent,
    });
  }
  for (const cursor = footnotes.uses.iter(); cursor.value; cursor.next())
    useIds.set(cursor.from, useIds.size);
  for (const cursor = footnotes.uses.iter(); cursor.value; cursor.next()) {
    const use = footnotes.useAt(cursor.from)!,
      resolved = footnotes.referenceAt(cursor.from);
    uses.push({
      label: use.label,
      sourceLabel: use.sourceLabel,
      ...(use.ownerFrom === undefined ? {} : { owner: definitionIds.get(use.ownerFrom) }),
      ...(resolved
        ? {
            number: resolved.note.number,
            referenceNumber: resolved.note.references.findIndex((r) => r.from === cursor.from) + 1,
          }
        : {}),
    });
  }
  const notes = [...footnotes.labels]
    .map((label) => footnotes.note(label))
    .filter((note) => note !== undefined)
    .sort((a, b) => a.number - b.number)
    .map((note) => ({
      label: note.definition.label,
      number: note.number,
      definitionId: definitionIds.get(note.definition.from),
      referenceIds: note.references.map((use) => useIds.get(use.from)),
    }));
  tree.iterate({
    enter(node) {
      if (node.name === 'Image') {
        const value = imageSource(doc, node.node, refs);
        if (value)
          images.push({
            source: uri(value.source),
            alt: value.alt,
            ...(value.title === undefined ? {} : { title: value.title }),
          });
        return false;
      }
    },
  });
  const headings = outline.headings.map((heading) => {
    let node = tree.resolveInner(heading.from, 1);
    while (node.parent && !/^(?:ATX|Setext)Heading/.test(node.name)) node = node.parent;
    return {
      level: heading.level,
      text: headingText(doc, node, refs, 'off', formatting),
      anchor: heading.anchor,
    };
  });
  return { definitions, uses, notes, headings, images };
}
function exportedValues(
  source: string,
  syntax: SyntaxOptions = defaultSyntaxOptions,
  formatting: Readonly<FormattingOptions> = defaultFormattingOptions,
) {
  const { values } = parseExportMarkdown(source, syntax, formatting),
    definitionIds = new Map(values.definitions.map((d, i) => [d.id, i])),
    useIds = new Map(values.uses.map((u, i) => [u.id, i]));
  return {
    definitions: values.definitions.map(({ label, sourceLabel, hasContent }) => ({
      label,
      sourceLabel,
      hasContent,
    })),
    uses: values.uses.map(({ owner, label, sourceLabel, number, referenceNumber }) => ({
      label,
      sourceLabel,
      ...(number === undefined ? {} : { number, referenceNumber }),
      ...(owner === undefined ? {} : { owner: definitionIds.get(owner) }),
    })),
    notes: values.notes.map((note) => ({
      ...note,
      definitionId: definitionIds.get(note.definitionId),
      referenceIds: note.referenceIds.map((id) => useIds.get(id)),
    })),
    headings: values.headings.map(({ level, text, anchor }) => ({ level, text, anchor })),
    images: values.images.map(({ source, alt, title }) => ({
      alt,
      ...(title === undefined ? {} : { title }),
      source: uri(source),
    })),
  };
}
function compare(
  source: string,
  syntax: SyntaxOptions = defaultSyntaxOptions,
  formatting: Readonly<FormattingOptions> = defaultFormattingOptions,
) {
  const expected = editorValues(source, syntax, formatting),
    actual = exportedValues(source, syntax, formatting);
  expect(actual, JSON.stringify({ source, expected, actual }, null, 2)).toEqual(expected);
  return actual;
}

describe('independent footnote graph values', () => {
  it.each([
    '甲😀[^b] then[^a] again[^b] missing[^x]\n\n[^a]: A\n\n[^b]: B',
    'use[^STRASSE] and[^σ]\n\n[^Straße]: A\n\n[^ς]: B',
    'use[^n]\n\n[^n]:\n\n[^n]: first\n\n[^N]: second',
    '[^orphan]: text[^a]\n\n[^a]: A\n\nend',
    'use[^b] and[^a]\n\n[^a]: A[^c]\n\n[^b]: B[^b][^c]\n\n[^c]: C[^a]',
    '`[^a]` ![alt[^a]](x) <!--[^a]-->\n\n```\n[^a]: fake\n```\n\n<script>[^a]</script>\n\n[^a]: real',
    'use[^q][^l]\n\n> [^q]: first\n>\n>     second[^l]\n\n- [^l]: first\n\n      second[^q]\n\nend',
    'use[^a]\n\n[^a]: first\n\n    [^b]: nested[^a]\n\n[^b]: later',
    'use[^a]\n\n[^a]: [id]: /target\n\nend',
  ])('matches definition ownership, reachable order, numbering and backlinks: %s', (source) => {
    compare(source);
  });
  it('exposes immutable values without annotating or changing raw token contents', () => {
    const parsed = parseExportMarkdown(
      'x[^a] ![img](a.png)\n\n[^a]: A',
      defaultSyntaxOptions,
      defaultFormattingOptions,
    );
    expect(
      Object.isFrozen(parsed.values) &&
        Object.isFrozen(parsed.values.notes[0]?.referenceIds) &&
        Object.isFrozen(parsed.values.uses[0]),
    ).toBe(true);
    expect(parsed.values.notes).toHaveLength(1);
    expect(parsed.values.uses[0]).toMatchObject({ number: 1, referenceNumber: 1 });
    expect(parsed.values.images[0]).toMatchObject({ source: 'a.png', alt: 'img' });
    const before = JSON.stringify(parsed.tokens);
    expect(buildExportValues(parsed.tokens, parsed.formatting)).toEqual(parsed.values);
    expect(JSON.stringify(parsed.tokens)).toBe(before);
    const image = parsed.tokens
      .flatMap((token) => token.children ?? [])
      .find((token) => token.type === 'image')!;
    image.attrSet('src', 'changed.png');
    expect(parsed.values.images[0]?.source).toBe('a.png');
  });
});

describe('independent heading and image values', () => {
  it.each([
    '# Hello\n\n# Hello\n\n# Hello-1\n\n# Hello\n\n# !!!\n\n# section\n\n# 中文 😀',
    '# **Bold** &amp; [link](/u) `code` <u>under</u> ![A *alt*](/img) \\* <!--secret-->[^n] #\n\n[^n]: note',
    '---\n# metadata\n---\n\n> ## Quote\n\n- ### List\n\nSetext\n======\n\n```\n# code\n```\n\n[^n]: # note\n\nend',
    '# $x$ :smile: ![:smile: $x$](a)\n\n# <span>literal</span> <kbd>key</kbd>',
    '# before` x `after\n\n# <u><mark>x</mark></u> <u>mismatch</kbd>',
    '![甲😀](<assets/a b.svg> "T") ![**bold** and *em*](x) ![a <b>bold</b>](x)',
    '![`code*` &amp; \\*](a\\(b\\).svg) ![a [link](https://example.invalid)](x) ![outer ![inner](y)](x)',
    '![a\nb](x) ![` code  `](x) ![`   `](x) ![`` `a` ``](x) ![empty]()',
    '![` \u00a0 `](x) ![\u00a0](x)',
    '![:smile: $x$ [^a] <!--secret-->](x)\n\n[^a]: note',
    '![甲][Straße] ![missing]\n\n[STRASSE]: a.svg "title"\n[strasse]: b.svg',
    '> ![a\n> b](x)\n\n[^n]: ![note](x)',
  ])('matches visible heading labels, stable slugs and image resources: %s', (source) => {
    compare(source);
  });
  it('keeps canonical anchors stable when HTML breaks become literal in displayed labels', () => {
    const source = '# A<br>B\n\n# A B';
    const enabled = compare(source),
      disabled = compare(source, defaultSyntaxOptions, {
        ...defaultFormattingOptions,
        renderHtmlBreaks: false,
      });
    expect(disabled.headings.map((h) => h.anchor)).toEqual(enabled.headings.map((h) => h.anchor));
    expect(disabled.headings[0]?.text).toBe('A<br>B');
    expect(
      compare('![A<br>B](x)', defaultSyntaxOptions, {
        ...defaultFormattingOptions,
        renderHtmlBreaks: false,
      }).images[0]?.alt,
    ).toBe('AB');
  });
});

describe('100 independent files: complete footnote, heading and image values', () => {
  const sources = manifest.cases.map((entry) => ({
    file: entry.file,
    text: parseLineEndings(readFileSync(resolve('tests/fixtures/corpus', entry.file), 'utf8')).text,
  }));
  for (const feature of ['default', ...syntaxFeatures.map((f) => f[0])] as const)
    it(feature, () => {
      const syntax =
        feature === 'default'
          ? defaultSyntaxOptions
          : updateSyntaxOptions(defaultSyntaxOptions, { [feature]: false });
      const differences = [];
      for (const { file, text } of sources) {
        const expected = editorValues(text, syntax),
          actual = exportedValues(text, syntax);
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          // Key order is not semantic; retain exact values, ownership and occurrence order.
          try {
            expect(actual).toEqual(expected);
          } catch {
            differences.push({ file, expected, actual });
          }
        }
      }
      expect(differences, JSON.stringify(differences, null, 2)).toEqual([]);
    });
  for (const [name, formatting] of [
    ['loose', { ...defaultFormattingOptions, strict: false }],
    ['literal HTML breaks', { ...defaultFormattingOptions, renderHtmlBreaks: false }],
    ['joined lines', { ...defaultFormattingOptions, preserveSingleNewline: false }],
    [
      'combined layout',
      {
        strict: false,
        renderHtmlBreaks: false,
        preserveSingleNewline: false,
        firstLineIndent: true,
      },
    ],
  ] as const)
    it(name, () => {
      for (const { file, text } of sources)
        expect(exportedValues(text, defaultSyntaxOptions, formatting), file).toEqual(
          editorValues(text, defaultSyntaxOptions, formatting),
        );
    });
});
