import { describe, expect, it } from 'vitest';
import { Text, EditorSelection } from '@codemirror/state';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseExportMarkdown } from '../../src/shared/markdown/export-parser';
import { createSourceParser } from '../../src/shared/markdown/source-parser';
import { inlineSemanticSpans, projectInline } from '../../src/shared/markdown/inline-projection';
import { buildReferenceIndex } from '../../src/shared/markdown/references';
import { buildFootnoteIndex } from '../../src/shared/markdown/footnotes';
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
import type { ExportTypographyMode } from '../../src/shared/markdown/export-presentation';
import { parseLineEndings } from '../../src/shared/eol';
import manifest from '../fixtures/corpus/manifest.json';
import type { SyntaxNode } from '@lezer/common';
import { tableSource } from '../../src/renderer/editor/tables';
import { calloutContext } from '../../src/shared/markdown/callouts';
import { renderDecisions } from '../../src/renderer/editor/live-preview/decisions';
import { headingText } from '../../src/shared/markdown/document-outline';

interface Character {
  text: string;
  styles: string[];
  kind: string;
}
function editorValues(
  source: string,
  syntax: SyntaxOptions,
  formatting: Readonly<FormattingOptions>,
  typography: ExportTypographyMode,
) {
  const doc = Text.of(source.split('\n')),
    tree = createSourceParser(syntax, formatting).parse(source),
    references = buildReferenceIndex(doc, tree),
    footnotes = buildFootnoteIndex(doc, tree);
  const results: Character[][] = [];
  const blockLines = renderDecisions(doc, tree, EditorSelection.single(0), {
    sourceMode: false,
    revealFocusedBlocks: false,
    typography,
    formatting,
  })
    .blockWidgets.filter((block) =>
      ['heading', 'quote', 'list-item', 'footnote'].includes(block.kind),
    )
    .flatMap((block) => block.lines);
  const section = (node: SyntaxNode, bounds = node): Character[] => {
    const projected = projectInline(
      inlineSemanticSpans(doc, node, doc.length, references, footnotes, typography, formatting),
    );
    const hidden = [...projected.hiddenRanges];
    // Read actual preview-run boundaries for structural prefixes; ordinary
    // paragraph projection itself deliberately knows nothing about list layout.
    for (
      let number = doc.lineAt(node.from).number;
      number <= doc.lineAt(node.to).number;
      number++
    ) {
      const line = doc.line(number);
      const runs = blockLines
        .flatMap((entry) => entry.runs)
        .filter(
          (run) =>
            run.to > line.from && run.from <= line.to && run.to > node.from && run.from < node.to,
        )
        .sort((a, b) => a.from - b.from);
      if (runs[0] && runs[0].from > line.from)
        hidden.push({ from: line.from, to: runs[0].from, kind: 'actual structural prefix' });
    }
    let from = bounds.from,
      to = bounds.to;
    const callout = syntax.callouts ? calloutContext(doc, node) : undefined;
    if (callout && callout.marker.from === node.from) from = doc.lineAt(callout.marker.to).to + 1;
    const heading = /^(?:ATX|Setext)Heading/.test(node.name);
    if (heading) {
      for (const mark of node.getChildren('HeaderMark'))
        hidden.push({
          from: node.name.startsWith('Setext') ? doc.lineAt(mark.from).from - 1 : mark.from,
          to: mark.to,
          kind: 'header',
        });
    }
    for (const marker of ['QuoteMark', 'FootnoteIndent', 'TaskMarker'])
      for (const mark of node.getChildren(marker))
        hidden.push({
          from: marker === 'QuoteMark' ? doc.lineAt(mark.from).from : mark.from,
          to:
            mark.to +
            (marker === 'QuoteMark' && /^[ \t]$/.test(doc.sliceString(mark.to, mark.to + 1))
              ? 1
              : 0),
          kind: 'structural',
        });
    if (node.name === 'TableCell') {
      while (from < to && /[ \t]/.test(doc.sliceString(from, from + 1))) from++;
      while (to > from && /[ \t]/.test(doc.sliceString(to - 1, to))) to--;
    }
    const values: Character[] = [];
    for (let position = from; position < to;) {
      const widget = projected.inlineWidgets.find((range) => range.from === position);
      const next = widget?.to ?? position + 1;
      if (hidden.some((range) => range.from <= position && range.to > position)) {
        position++;
        continue;
      }
      const styles = [
        ...new Set(
          projected.styleMarks
            .filter((mark) => mark.from <= position && mark.to >= next)
            .map((mark) => mark.style),
        ),
      ].sort();
      const text = widget?.text ?? doc.sliceString(position, next),
        kind =
          widget && ['break', 'math', 'image', 'footnote'].includes(widget.kind)
            ? widget.kind
            : 'text';
      for (const unit of text.split('')) values.push({ text: unit, styles, kind });
      position = next;
    }
    if (heading || node.name === 'Task') {
      while (values.length && /[ \t]/.test(values[0]!.text)) values.shift();
      while (values.length && /[ \t]/.test(values.at(-1)!.text)) values.pop();
    }
    return values;
  };
  tree.iterate({
    enter(ref) {
      if (
        ['Image', 'FencedCode', 'CodeBlock', 'Frontmatter', 'HTMLBlock', 'CommentBlock'].includes(
          ref.name,
        )
      )
        return false;
      if (ref.name === 'Table') {
        const table = tableSource(doc, ref.node);
        if (!table) throw Error('Invalid editor table');
        for (const row of [table.header, ...table.rows])
          for (const cell of row.cells.slice(0, table.columns)) {
            if (cell.from === cell.to) {
              results.push([]);
              continue;
            }
            let node: SyntaxNode | null = tree.resolve(cell.from, 1);
            while (node && node.name !== 'TableCell') node = node.parent;
            if (!node) throw Error('Missing actual editor cell node');
            results.push(section(node, { ...node, from: cell.from, to: cell.to }));
          }
        return false;
      }
      if (
        !['Paragraph', 'Task'].includes(ref.name) &&
        !/^(?:ATX|Setext)Heading[1-6]$/.test(ref.name)
      )
        return;
      results.push(section(ref.node));
      return false;
    },
  });
  return results;
}
function compare(
  source: string,
  typography: ExportTypographyMode = 'off',
  syntax: SyntaxOptions = defaultSyntaxOptions,
  formatting: Readonly<FormattingOptions> = defaultFormattingOptions,
) {
  const result = parseExportMarkdown(source, syntax, formatting, typography);
  const actual = result.presentation.map((section) =>
    section.runs.flatMap((run) =>
      run.text.split('').map((text) => ({ text, styles: [...run.styles], kind: run.kind })),
    ),
  );
  const expected = editorValues(source, syntax, formatting, typography);
  const readable = (sections: Character[][]) =>
    sections.map((section) => {
      const runs: Array<{ text: string; styles: string[]; kind: string }> = [];
      for (const character of section) {
        const last = runs.at(-1);
        if (
          last &&
          last.kind === character.kind &&
          JSON.stringify(last.styles) === JSON.stringify(character.styles)
        )
          last.text += character.text;
        else runs.push({ ...character });
      }
      return runs;
    });
  expect(
    actual,
    JSON.stringify({ source, actual: readable(actual), expected: readable(expected) }),
  ).toEqual(expected);
  const doc = Text.of(source.split('\n')),
    tree = createSourceParser(syntax, formatting).parse(source),
    refs = buildReferenceIndex(doc, tree),
    labels: string[] = [];
  tree.iterate({
    enter(node) {
      if (/^(?:ATX|Setext)Heading[1-6]$/.test(node.name)) {
        for (let parent = node.node.parent; parent; parent = parent.parent)
          if (parent.name === 'FootnoteDefinition') return false;
        labels.push(headingText(doc, node.node, refs, typography, formatting));
        return false;
      }
      if (
        ['Frontmatter', 'FencedCode', 'CodeBlock', 'HTMLBlock', 'CommentBlock'].includes(node.name)
      )
        return false;
    },
  });
  expect(
    result.values.headings.map((heading) => heading.text),
    source,
  ).toEqual(labels);
  return result;
}
describe('independent safe inline presentation values', () => {
  it('compares literal HTML boundaries for block and inline tag names when HTML is disabled', () => {
    const syntax = updateSyntaxOptions(defaultSyntaxOptions, { html: false });
    for (const tag of ['div', 'section', 'script', 'span', 'u', 'custom-tag'])
      for (const source of [
        `<${tag}>\nbody\n</${tag}>\nafter`,
        `before <${tag}>\nbody\n</${tag}>\nafter`,
      ])
        compare(source, 'render', syntax);
    for (const tag of [
      '<!DOCTYPE html>',
      '<!doctype html>',
      '<![CDATA[text]]>',
      '<![cdata[text]]>',
      '<div/invalid>',
      '<div/>',
      '<!-- comment -->',
      '<? instruction ?>',
    ])
      compare('before\n' + tag + '\nafter', 'render', syntax);
  });
  it('compares whitespace and protected soft breaks under all display options', () => {
    for (const preserveSingleNewline of [true, false])
      for (const renderHtmlBreaks of [true, false])
        for (const source of [
          'A \n  B',
          'A  \n  B',
          'A\\\n  B',
          'A <kbd>key\nline</kbd> <code>code\nline</code> <u>prose\nline</u>',
        ])
          compare(source, 'render', defaultSyntaxOptions, {
            ...defaultFormattingOptions,
            preserveSingleNewline,
            renderHtmlBreaks,
          });
  });
  it('compares nested semantic contexts without converting protected punctuation', () => {
    const bodies = [
      String.raw`A \"literal\" &quot;entity&quot; "quote" -- ...`,
      '<u>"word" <kbd>"key"</kbd> -- ...</u>',
      '**"bold"** [\'link\'](/target) `"code"` $"x"$ !["image"](x)',
      'A<!--note-->"quote" **x**--...',
      'A <code>"code"\nline</code> "after"',
    ];
    for (const mode of ['off', 'input', 'render'] as const)
      for (const body of bodies)
        for (const source of [
          body,
          body
            .split('\n')
            .map((line) => '> ' + line)
            .join('\n'),
          '- ' + body.replaceAll('\n', '\n  '),
          'use[^n]\n\n[^n]: ' + body.replaceAll('\n', '\n    '),
          '| A |\n| - |\n| ' + body.replaceAll('\n', '<br>') + ' |',
        ])
          compare(source, mode);
  });
  it.each([
    'A <u>甲😀 &amp;</u> <kbd>key</kbd> <mark>hi</mark>',
    'before <b>**strong** *em* ==mark==</b> after',
    'A <u><mark>nested</mark></u> <u>mismatch</kbd> <u></u> <span>literal</span>',
    'A <!-- secret &amp; --> <br> B<br a="x">C<br/>D<br />E',
    'A ` x\ny ` B `   ` `&amp; <u>x</u>`',
    'A :smile: $x+1$ ![alt](a.png) [link](https://example.invalid)',
    'A\nB  \nC\\\nD',
    '# <u>Title</u> **bold** #',
    '| A | B |\n| - | - |\n| <u>a &amp;</u> | `a\\|b` |',
    '> A <u>under\n> line</u> after\n\n- **list**\n\nuse[^n]\n\n[^n]: <mark>note</mark>',
  ])('matches exact glyphs, controlled styles and breaks: %s', (source) => {
    compare(source);
  });
  it.each(['off', 'input', 'render'] as const)('compares smart punctuation strategy %s', (mode) => {
    for (const source of [
      'He said "hello". don\'t \'quote\' 甲😀 "乙"',
      'word -- next --- done... word ---- .....',
      '**"bold"** and *\'italic\'* <u>"text"...</u>',
      '`"code" -- ...` <kbd>"key" -- ...</kbd> <code>"literal"</code> "prose"',
      '&quot;quoted&quot; \\"escape\\" &period;&period;&period; text...',
      '$"x"$ !["image"](x) <https://example.invalid/a--b> ["label"](x)',
      'before <span title="literal -- ...">"text"</span> and <tag title="unfinished -- ...',
      String.raw`a \"escaped\" &quot;entity&quot; &#39;apostrophe&#39; &#45;&#45; \-\- x...`,
      'A <kbd>key\nline</kbd> <code>code\nline</code> <u>prose\nline</u>',
      '> "quote" -- ...\n> **text**\n\n- "list" -- ...\n\n# "heading" --- end...',
    ])
      compare(source, mode);
  });
  it('freezes presentation and keeps raw tokens and independent values unchanged under render strategy', () => {
    const source = 'A "quote" -- ... &quot; $x$ ![alt](x) <u>under</u>';
    const off = parseExportMarkdown(source, defaultSyntaxOptions, defaultFormattingOptions),
      render = parseExportMarkdown(
        source,
        defaultSyntaxOptions,
        defaultFormattingOptions,
        'render',
      );
    expect(render.tokens).toEqual(off.tokens);
    expect(render.values).toEqual(off.values);
    expect(
      Object.isFrozen(render.presentation) &&
        Object.isFrozen(render.presentation[0]) &&
        Object.isFrozen(render.presentation[0]?.runs) &&
        Object.isFrozen(render.presentation[0]?.runs[0]) &&
        Object.isFrozen(render.presentation[0]?.runs[0]?.styles),
    ).toBe(true);
    expect(render.presentation[0]?.runs.map((run) => run.text).join('')).toContain('“quote” – …');
    const first = render.tokens.find((token) => token.type === 'inline')!.children![0]!;
    first.content = 'changed';
    expect(render.presentation[0]?.runs.map((run) => run.text).join('')).toContain('“quote” – …');
  });
  it('updates directory display punctuation while preserving canonical anchors and opaque labels', () => {
    const source =
      '# "A" -- ... <!--note--> [^n] !["alt"](x) `"code"` <kbd>"key"</kbd>\n\n[^n]: note\n\n# "A" -- ...';
    const off = compare(source),
      render = compare(source, 'render');
    expect(render.values.headings.map((heading) => heading.anchor)).toEqual(
      off.values.headings.map((heading) => heading.anchor),
    );
    expect(render.values.headings[0]?.text).toContain('“A” – …');
    expect(render.values.headings[0]?.text).toContain('"alt" "code" "key"');
    expect(render.values.headings[0]?.text).not.toContain('note');
    expect(render.values.headings[0]?.text).not.toContain('[^n]');
  });
  it('exposes only controlled values for recognized HTML tags and never copies attributes', () => {
    const result = compare(
      'A <u onclick="run()" style="color:red" data-url="https://evil.invalid">safe</u><br onerror="run()">B',
    );
    expect(result.presentation[0]?.runs).toEqual([
      { text: 'A ', styles: [], kind: 'text' },
      { text: 'safe', styles: ['underline'], kind: 'text' },
      { text: '\n', styles: [], kind: 'break' },
      { text: 'B', styles: [], kind: 'text' },
    ]);
    expect(JSON.stringify(result.presentation)).not.toMatch(/onclick|onerror|style=|https:/);
    expect(
      result.tokens
        .find((token) => token.type === 'inline')
        ?.children?.some((token) => token.content.includes('onclick')),
    ).toBe(true);
  });
  it('handles thousands of adjacent HTML pairs without losing values or adding executable fields', () => {
    const result = parseExportMarkdown(
      'prefix ' + '<u>x</u>'.repeat(5000),
      defaultSyntaxOptions,
      defaultFormattingOptions,
      'render',
    );
    expect(result.presentation[0]?.runs).toEqual([
      { text: 'prefix ', styles: [], kind: 'text' },
      { text: 'x'.repeat(5000), styles: ['underline'], kind: 'text' },
    ]);
  });
  it('compares 200 deterministic mixed punctuation and protected-token sequences', () => {
    const fragments = [
      'word ',
      '甲😀 ',
      '"',
      "'",
      '--',
      '---',
      '...',
      '....',
      ' ',
      '&quot;',
      String.raw`\"`,
      '<u>"under"</u>',
      '<kbd>"key"</kbd>',
      '`"code"`',
      '$"x"$',
      '["label"](/target)',
      '!["alt"](x)',
      ':smile:',
      '<!--note-->',
      '<span>',
      '</span>',
    ];
    let seed = 193;
    for (let sample = 0; sample < 200; sample++) {
      let source = 'prose ';
      for (let part = 0; part < 10; part++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        source += fragments[seed % fragments.length];
      }
      compare(source, 'render');
    }
  });
});

describe('100 independent files: every inline display glyph and style', () => {
  const sources = manifest.cases.map((entry) => ({
    file: entry.file,
    source: parseLineEndings(readFileSync(resolve('tests/fixtures/corpus', entry.file), 'utf8'))
      .text,
  }));
  function corpus(
    mode: ExportTypographyMode,
    syntax: SyntaxOptions,
    formatting: Readonly<FormattingOptions>,
  ) {
    const differences = [];
    for (const { file, source } of sources)
      try {
        compare(source, mode, syntax, formatting);
      } catch (error) {
        differences.push({ file, error: String(error) });
      }
    expect(differences, JSON.stringify(differences, null, 2)).toEqual([]);
  }
  for (const mode of ['off', 'input', 'render'] as const) {
    for (const feature of ['default', ...syntaxFeatures.map((feature) => feature[0])] as const)
      it(mode + ' / ' + feature, () =>
        corpus(
          mode,
          feature === 'default'
            ? defaultSyntaxOptions
            : updateSyntaxOptions(defaultSyntaxOptions, { [feature]: false }),
          defaultFormattingOptions,
        ),
      );
    for (const [name, formatting] of [
      ['loose', { ...defaultFormattingOptions, strict: false }],
      ['joined lines', { ...defaultFormattingOptions, preserveSingleNewline: false }],
      ['literal br', { ...defaultFormattingOptions, renderHtmlBreaks: false }],
      [
        'combined',
        {
          strict: false,
          preserveSingleNewline: false,
          renderHtmlBreaks: false,
          firstLineIndent: true,
        },
      ],
    ] as const)
      it(mode + ' / ' + name, () => corpus(mode, defaultSyntaxOptions, formatting));
  }
});
