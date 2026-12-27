import { Text } from '@codemirror/state';
import { mathSource } from '../../src/shared/markdown/math-source';
import { inlineNodeSemantics } from '../../src/shared/markdown/inline-semantics';
import { buildReferenceIndex } from '../../src/shared/markdown/references';
import { describe, expect, it } from 'vitest';
import type { Token } from 'markdown-it';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseExportMarkdown } from '../../src/shared/markdown/export-parser';
import {
  defaultSyntaxOptions,
  syntaxFeatures,
  updateSyntaxOptions,
  type SyntaxOptions,
} from '../../src/shared/markdown/syntax-options';
import { defaultFormattingOptions } from '../../src/shared/markdown/formatting-options';
import { createSourceParser } from '../../src/shared/markdown/source-parser';
import { parseLineEndings } from '../../src/shared/eol';
import manifest from '../fixtures/corpus/manifest.json';

function flatten(tokens: readonly Token[]): Token[] {
  return tokens.flatMap((token) => [token, ...flatten(token.children ?? [])]);
}
const parse = (text: string, patch: Partial<SyntaxOptions> = {}) =>
  flatten(
    parseExportMarkdown(
      text,
      updateSyntaxOptions(defaultSyntaxOptions, patch),
      defaultFormattingOptions,
    ).tokens,
  );

describe('independent markdown-it explicit-boundary adapter', () => {
  it('snapshots all layout options and keeps literal br, root indentation and soft breaks explicit', () => {
    const source = 'root<br>line\nsoft\n\n> quote\n\n- nested',
      options = { ...defaultSyntaxOptions },
      layout = {
        ...defaultFormattingOptions,
        renderHtmlBreaks: false,
        firstLineIndent: true,
        preserveSingleNewline: false,
      };
    const result = parseExportMarkdown(source, options, layout),
      tokens = flatten(result.tokens);
    layout.firstLineIndent = false;
    options.html = false;
    expect(result.formatting.firstLineIndent).toBe(true);
    expect(result.syntax.html).toBe(true);
    expect(Object.isFrozen(result.formatting) && Object.isFrozen(result.syntax)).toBe(true);
    expect(tokens.filter((t) => t.meta?.firstLineIndent)).toHaveLength(1);
    expect(tokens.some((t) => t.type === 'html_inline')).toBe(false);
    expect(tokens.some((t) => t.type === 'text' && t.content.includes('<br>'))).toBe(true);
    expect(tokens.some((t) => t.type === 'softbreak')).toBe(true);
  });
  it('requires complete nonempty mermaid fences and classifies a ZenUML body', () => {
    for (const source of [
      '```mermaid\nflowchart TD\nA-->B',
      '```mermaid\n\n```',
      '```zenuml\nA->B\n```',
    ])
      expect(
        parse(source).some((t) => t.meta?.diagram),
        source,
      ).toBe(false);
    expect(
      parse('> ```mermaid extra\n> zenuml\n> A->B\n> ```').find((t) => t.type === 'fence')?.meta
        ?.diagram,
    ).toBe('zenuml');
  });
  it('preserves short-table cell content, alignment, ragged rows and following block boundaries', () => {
    const tokens = parse(
      '> A | B\n> - | -:\n> 甲\\|乙 | **丙**\n> 短\n> 多 | 两 | 忽略\n>\n> # tail',
    );
    expect(tokens.filter((t) => t.type === 'table_open')).toHaveLength(1);
    expect(tokens.filter((t) => t.type === 'inline').map((t) => t.content)).toEqual([
      'A',
      'B',
      '甲|乙',
      '**丙**',
      '短',
      '',
      '多',
      '两',
      'tail',
    ]);
    expect(
      tokens.filter((t) => t.type === 'td_open' && t.attrGet('style') === 'text-align:right'),
    ).toHaveLength(3);
    expect(tokens.filter((t) => t.type === 'strong_open')).toHaveLength(1);
    expect(
      parse('^a\\q^ ~a\\ b~')
        .filter((t) => t.type === 'text')
        .map((t) => t.content)
        .join(''),
    ).toBe('aq a b');
  });
  it('requires an unescaped pipe in the short-table header and retains non-ASCII cell spaces', () => {
    expect(parse('A\\|B\n- |\nvalue').some((t) => t.type === 'table_open')).toBe(false);
    const cells = parse('A | B\n- | -\n\u00a0x\u00a0 | \u2003y\u2003')
      .filter((t) => t.type === 'inline')
      .map((t) => t.content);
    expect(cells).toEqual(['A', 'B', '\u00a0x\u00a0', '\u2003y\u2003']);
  });
  it('parses actual GFM tokens and extension content without rewriting the input', () => {
    const source =
      '# title\n\n- [x] task\n\n|a|b|\n|-|-|\n|1|2|\n\n~~cut~~ ==**mark**== H~2~O X^2^ :+1: $x+1$';
    const tokens = parse(source);
    for (const type of [
      'heading_open',
      'table_open',
      's_open',
      'mark_open',
      'strong_open',
      'sub_open',
      'sup_open',
      'emoji',
      'math_inline',
    ])
      expect(
        tokens.some((token) => token.type === type),
        type,
      ).toBe(true);
    expect(tokens.find((t) => t.type === 'math_inline')?.content).toBe('x+1');
    expect(tokens.find((t) => t.type === 'emoji')?.content).toBe('👍');
    expect(tokens.find((t) => t.type === 'list_item_open')?.meta?.task).toBe(true);
    expect(tokens.find((t) => t.type === 'inline' && t.content === 'task')).toBeDefined();
  });
  it('preserves invalid, escaped, code and unclosed extensions as literal content', () => {
    for (const text of [
      '== a==',
      '==a ==',
      '===a===',
      '==unclosed',
      '$ x$',
      '$x $',
      '$x$2',
      '$$x',
      '^a b^',
      '~a b~',
    ])
      expect(
        parse(text).filter((t) =>
          ['mark_open', 'math_inline', 'math_block', 'sup_open', 'sub_open'].includes(t.type),
        ),
        text,
      ).toEqual([]);
    expect(
      parse('`==x== $x$ :smile: ^x^`')
        .filter((t) => t.type === 'code_inline')
        .map((t) => t.content),
    ).toEqual(['==x== $x$ :smile: ^x^']);
    expect(
      parse('\\==x\\== \\$x\\$ \\:smile:').filter((t) =>
        ['emoji', 'math_inline', 'mark_open'].includes(t.type),
      ),
    ).toEqual([]);
    expect(parse(':unknown_emoji:').find((t) => t.type === 'emoji')?.content).toBe(
      ':unknown_emoji:',
    );
  });
  it('resolves highlight delimiters with nesting, links and escaped endpoints', () => {
    const tokens = parse('==outer *inner* [link](https://example.test)== and [==label==](url)');
    expect(tokens.filter((t) => t.type === 'mark_open')).toHaveLength(2);
    expect(tokens.filter((t) => t.type === 'mark_close')).toHaveLength(2);
    expect(tokens.filter((t) => t.type === 'link_open').map((t) => t.attrGet('href'))).toEqual([
      'https://example.test',
      'url',
    ]);
    expect(parse('==a\\==b==').filter((t) => t.type === 'mark_open')).toHaveLength(1);
  });
  it('extracts metadata, math, TOC, diagrams, tasks and root callouts in real containers', () => {
    const text =
      '---\ntitle: **opaque**\n---\n\n[TOC]\n\n> [!NOTE]\n> body\n\n> $$\n> x+y\n> $$\n\n- $$z$$\n\n```mermaid\nflowchart TD\nA-->B\n```';
    const tokens = parse(text);
    expect(tokens.find((t) => t.type === 'frontmatter')?.content).toBe('title: **opaque**\n');
    expect(tokens.filter((t) => t.type === 'strong_open')).toEqual([]);
    expect(tokens.filter((t) => t.type === 'toc')).toHaveLength(1);
    expect(tokens.filter((t) => t.type === 'math_block').map((t) => t.content)).toEqual([
      '\nx+y\n',
      'z',
    ]);
    expect(tokens.find((t) => t.type === 'blockquote_open')?.meta?.callout).toBe('note');
    expect(tokens.find((t) => t.type === 'fence')?.meta?.diagram).toBe('mermaid');
    expect(parse('> > [!NOTE]\n> > nested').some((t) => t.meta?.callout)).toBe(false);
    expect(parse('> [!note]\n> lowercase').some((t) => t.meta?.callout)).toBe(false);
  });
  it('extracts footnote blocks and inline references, retaining duplicate and missing labels', () => {
    const tokens = parse(
      'text[^a] [^missing]\n\n[^a]: first\n\n    second **bold**\n\n[^a]: duplicate',
    );
    expect(
      tokens.filter((t) => t.type === 'footnote_definition_open').map((t) => t.meta?.label),
    ).toEqual(['a', 'a']);
    expect(tokens.filter((t) => t.type === 'footnote_reference').map((t) => t.content)).toEqual([
      'a',
      'missing',
    ]);
    expect(tokens.filter((t) => t.type === 'strong_open')).toHaveLength(1);
    expect(tokens.filter((t) => t.type === 'inline').map((t) => t.content)).toContain(
      'second **bold**',
    );
  });
  it('independently disables every corresponding parser rule', () => {
    const cases: Array<[keyof SyntaxOptions, string, string]> = [
      ['tables', '|a|b|\n|-|-|', 'table_open'],
      ['tasks', '- [x] done', 'task'],
      ['strikethrough', '~~x~~', 's_open'],
      ['fencedCode', '```\nx\n```', 'fence'],
      ['autolinks', '<https://example.test>', 'link_open'],
      ['inlineMath', '$x$', 'math_inline'],
      ['blockMath', '$$x$$', 'math_block'],
      ['subscript', 'H~2~', 'sub_open'],
      ['superscript', 'X^2^', 'sup_open'],
      ['highlight', '==x==', 'mark_open'],
      ['footnotes', 'x[^a]\n\n[^a]: note', 'footnote_definition_open'],
      ['toc', '[TOC]', 'toc'],
      ['frontmatter', '---\na: b\n---', 'frontmatter'],
      ['emoji', ':smile:', 'emoji'],
      ['references', '[a][id]\n\n[id]: /relative-target', 'link_open'],
      ['horizontalRules', '***', 'hr'],
      ['html', '<u>x</u>', 'html_inline'],
      ['diagrams', '```mermaid\nflowchart TD\nA-->B\n```', 'diagram'],
      ['callouts', '> [!TIP]\n> body', 'callout'],
    ];
    expect(cases.map((c) => c[0]).sort()).toEqual(syntaxFeatures.map((f) => f[0]).sort());
    for (const [feature, source, type] of cases) {
      const exists = (tokens: Token[]) =>
        tokens.some((t) =>
          type === 'task' || type === 'diagram' || type === 'callout'
            ? Object.hasOwn(t.meta ?? {}, type)
            : t.type === type,
        );
      expect(exists(parse(source)), feature + ' enabled').toBe(true);
      expect(exists(parse(source, { [feature]: false })), feature + ' disabled').toBe(false);
    }
  });
  it('supports loose headings and independent HTML/autolink switches with caller isolation', () => {
    const strict = parseExportMarkdown(
      '#标题\n\n##\u2003标题',
      defaultSyntaxOptions,
      defaultFormattingOptions,
    );
    expect(flatten(strict.tokens).some((t) => t.type === 'heading_open')).toBe(false);
    const loose = parseExportMarkdown('#标题\n\n##\u2003标题', defaultSyntaxOptions, {
      ...defaultFormattingOptions,
      strict: false,
    });
    expect(
      flatten(loose.tokens)
        .filter((t) => t.type === 'heading_open')
        .map((t) => t.tag),
    ).toEqual(['h1', 'h2']);
    expect(
      parse('<u>x</u> <https://example.test>', { html: false }).filter(
        (t) => t.type === 'link_open',
      ),
    ).toHaveLength(1);
    expect(
      parse('<u>x</u> <https://example.test>', { autolinks: false }).filter(
        (t) => t.type === 'html_inline',
      ),
    ).toHaveLength(2);
    expect(
      parse('https://example.test www.example.test foo@example.test domain.test').filter(
        (t) => t.type === 'link_open',
      ),
    ).toHaveLength(3);
    expect(
      parse('<script>throw Error("untrusted")</script>').some((t) => t.type === 'html_block'),
    ).toBe(true);
  });
});

const nodeTokens: Record<string, string> = {
  Emoji: 'emoji',
  Task: 'task',
  StrongEmphasis: 'strong_open',
  Emphasis: 'em_open',
  InlineCode: 'code_inline',
  Strikethrough: 's_open',
  Highlight: 'mark_open',
  Subscript: 'sub_open',
  Superscript: 'sup_open',
  InlineMath: 'math_inline',
  BlockMath: 'math_block',
  Frontmatter: 'frontmatter',
  TableOfContents: 'toc',
  FootnoteDefinition: 'footnote_definition_open',
  FootnoteReference: 'footnote_reference',
  FencedCode: 'fence',
  CodeBlock: 'code_block',
  Table: 'table_open',
  HorizontalRule: 'hr',
  Blockquote: 'blockquote_open',
  ListItem: 'list_item_open',
  SetextHeading1: 'h1',
  SetextHeading2: 'h2',
  ATXHeading1: 'h1',
  ATXHeading2: 'h2',
  ATXHeading3: 'h3',
  ATXHeading4: 'h4',
  ATXHeading5: 'h5',
  ATXHeading6: 'h6',
};
describe('100-file independent parser structure comparison', () => {
  for (const entry of manifest.cases)
    it(entry.file, () => {
      const source = parseLineEndings(
        readFileSync(resolve('tests/fixtures/corpus', entry.file), 'utf8'),
      ).text;
      const tree = createSourceParser().parse(source),
        tokens = parse(source);
      const editor: Record<string, number> = {},
        exported: Record<string, number> = {};
      tree.iterate({
        enter(node) {
          const kind = nodeTokens[node.name];
          if (kind) editor[kind] = (editor[kind] ?? 0) + 1;
        },
      });
      for (const token of tokens) {
        const kind = token.type === 'heading_open' ? token.tag : token.type;
        if (Object.hasOwn(token.meta ?? {}, 'task')) exported.task = (exported.task ?? 0) + 1;
        if (Object.values(nodeTokens).includes(kind)) exported[kind] = (exported[kind] ?? 0) + 1;
      }
      expect(exported).toEqual(editor);
    });
});

describe('all syntax switches across the independent 100-file corpus', () => {
  const sources = manifest.cases.map((entry) => ({
    file: entry.file,
    text: parseLineEndings(readFileSync(resolve('tests/fixtures/corpus', entry.file), 'utf8')).text,
  }));
  for (const [feature] of syntaxFeatures)
    it(feature, () => {
      const options = updateSyntaxOptions(defaultSyntaxOptions, { [feature]: false }),
        editorParser = createSourceParser(options);
      const differences = [];
      for (const { file, text } of sources) {
        const editor: Record<string, number> = {},
          exported: Record<string, number> = {};
        editorParser.parse(text).iterate({
          enter(node) {
            const key = nodeTokens[node.name];
            if (key) editor[key] = (editor[key] ?? 0) + 1;
          },
        });
        for (const token of flatten(
          parseExportMarkdown(text, options, defaultFormattingOptions).tokens,
        )) {
          const key = token.type === 'heading_open' ? token.tag : token.type;
          if (Object.values(nodeTokens).includes(key)) exported[key] = (exported[key] ?? 0) + 1;
          if (Object.hasOwn(token.meta ?? {}, 'task')) exported.task = (exported.task ?? 0) + 1;
        }
        if (
          JSON.stringify(Object.entries(editor).sort()) !==
          JSON.stringify(Object.entries(exported).sort())
        )
          differences.push({ file, editor, exported });
      }
      expect(differences, JSON.stringify(differences, null, 2)).toEqual([]);
    });
});

describe('independent semantic values across corpus and switch configurations', () => {
  for (const feature of ['default', ...syntaxFeatures.map((f) => f[0])] as const)
    it(feature, () => {
      const options =
          feature === 'default'
            ? defaultSyntaxOptions
            : updateSyntaxOptions(defaultSyntaxOptions, { [feature]: false }),
        parser = createSourceParser(options);
      const differences = [];
      const uri = (value: string) => {
        try {
          return decodeURI(value);
        } catch {
          return value;
        }
      };
      for (const entry of manifest.cases) {
        const source = parseLineEndings(
            readFileSync(resolve('tests/fixtures/corpus', entry.file), 'utf8'),
          ).text,
          doc = Text.of(source.split('\n')),
          tree = parser.parse(source),
          refs = buildReferenceIndex(doc, tree);
        const expectedMath: unknown[] = [],
          expectedLinks: unknown[] = [];
        tree.iterate({
          enter(node) {
            const math = mathSource(doc, node.node);
            if (math?.tex.trim()) expectedMath.push([math.display, math.tex]);
            let opaqueLink = false;
            for (let parent = node.node.parent; parent; parent = parent.parent)
              if (['Link', 'Image', 'LinkReference'].includes(parent.name)) opaqueLink = true;
            const link = opaqueLink ? undefined : inlineNodeSemantics(doc, node.node, refs)?.mark;
            if (link?.style === 'link')
              expectedLinks.push([uri(link.href ?? ''), link.title ?? '']);
          },
        });
        const tokens = flatten(
          parseExportMarkdown(source, options, defaultFormattingOptions).tokens,
        );
        const actualMath = tokens
          .filter((t) => ['math_inline', 'math_block'].includes(t.type) && t.content.trim())
          .map((t) => [t.type === 'math_block', t.content]);
        const actualLinks = tokens
          .filter((t) => t.type === 'link_open')
          .map((t) => [uri(String(t.attrGet('href') ?? '')), t.attrGet('title') ?? '']);
        if (
          JSON.stringify(actualMath) !== JSON.stringify(expectedMath) ||
          JSON.stringify(actualLinks) !== JSON.stringify(expectedLinks)
        )
          differences.push({
            file: entry.file,
            expectedMath,
            actualMath,
            expectedLinks,
            actualLinks,
          });
      }
      expect(differences, JSON.stringify(differences, null, 2)).toEqual([]);
    });
});
