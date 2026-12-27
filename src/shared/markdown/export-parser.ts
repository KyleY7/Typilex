import MarkdownIt, { type Token, type Env } from 'markdown-it';
import type { SyntaxOptions } from './syntax-options';
import type { FormattingOptions } from './formatting-options';
import { installExportInline } from './export-inline';
import { htmlImage } from './image-markup';
import { installExportBlocks } from './export-blocks';
import { installExportTableRepair } from './export-tables';
import { buildExportValues, type ExportValues } from './export-values';
import {
  presentationTokens,
  buildExportPresentation,
  type PresentationToken,
  type ExportInlinePresentation,
  type ExportTypographyMode,
} from './export-presentation';

export interface ExportParse {
  readonly tokens: readonly Token[];
  readonly environment: Env;
  readonly syntax: SyntaxOptions;
  readonly formatting: Readonly<FormattingOptions>;
  readonly values: ExportValues;
  readonly typography: ExportTypographyMode;
  readonly presentation: readonly ExportInlinePresentation[];
}

/** Explicit-boundary parse only. HTML tokens remain untrusted; this API renders nothing. */
export function parseExportMarkdown(
  source: string,
  syntax: SyntaxOptions,
  formatting: Readonly<FormattingOptions>,
  typography: ExportTypographyMode = 'off',
  detailed = false,
): ExportParse {
  // Snapshot caller preferences so a future asynchronous consumer cannot alter this parse.
  const options = Object.freeze({ ...syntax });
  const layout = Object.freeze({ ...formatting });
  const md = new MarkdownIt('default', {
    html: options.html,
    linkify: options.autolinks,
    typographer: false,
    breaks: layout.preserveSingleNewline,
  });
  for (const [feature, rule] of [
    ['tables', 'table'],
    ['strikethrough', 'strikethrough'],
    ['fencedCode', 'fence'],
    ['autolinks', 'autolink'],
    ['references', 'reference'],
    ['horizontalRules', 'hr'],
  ] as const)
    if (!options[feature]) md.disable(rule);
  // GFM does not treat a bare foo.test domain as an automatic link.
  md.linkify.set({ fuzzyLink: false, fuzzyEmail: true });
  if (options.autolinks) {
    // An explicit www schema permits arbitrary domains while retaining the public
    // URL matcher's punctuation/parenthesis rules and excluding bare domains.
    const hosts = new MarkdownIt().linkify;
    md.linkify.add('www.', {
      validate(text, position) {
        const match = hosts.matchAtStart('http://www.' + text.slice(position));
        return match ? match.lastIndex - 'http://www.'.length : 0;
      },
      normalize(match) {
        match.url = 'http://' + match.text;
      },
    });
  }
  installExportInline(md, options);
  installExportBlocks(md, options, layout);
  if (options.tables) installExportTableRepair(md);

  if (options.footnotes)
    md.inline.ruler.before('link', 'myeditor_footnote', (state, silent) => {
      const match = /^\[\^([^\s[\]]{1,999})\]/.exec(state.src.slice(state.pos, state.posMax));
      if (!match) return false;
      if (!silent) {
        const token = state.push('footnote_reference', '', 0);
        token.content = match[1]!;
        token.markup = match[0];
      }
      state.pos += match[0].length;
      return true;
    });

  md.core.ruler.after('block', 'myeditor_structure', (state) => {
    const stack: Token[] = [];
    const lines = state.src.split('\n');
    for (let index = 0; index < state.tokens.length; index++) {
      const token = state.tokens[index]!;
      if (layout.firstLineIndent && token.type === 'paragraph_open' && token.level === 0)
        token.meta = { ...token.meta, firstLineIndent: true };
      if (
        options.diagrams &&
        token.type === 'fence' &&
        token.info.trim().split(/\s+/)[0]?.toLowerCase() === 'mermaid' &&
        token.content.trim() &&
        token.map &&
        token.map[1] > token.map[0] + 1 &&
        new RegExp('^[ \\t>]*' + token.markup[0] + '{' + token.markup.length + ',}[ \\t]*$').test(
          lines[token.map[1] - 1] ?? '',
        )
      )
        token.meta = {
          ...token.meta,
          diagram: /^\s*zenuml(?:\s|$)/.test(token.content) ? 'zenuml' : 'mermaid',
        };
      if (token.nesting === -1) stack.pop();
      if (token.type === 'inline') {
        const item = stack.at(-2),
          paragraph = stack.at(-1);
        const previous = state.tokens[index - 2];
        if (
          options.tasks &&
          item?.type === 'list_item_open' &&
          paragraph?.type === 'paragraph_open' &&
          previous === item &&
          /^\[[ xX]\][ \t]/.test(token.content)
        ) {
          item.meta = { ...item.meta, task: token.content[1]!.toLowerCase() === 'x' };
          token.content = token.content.slice(4);
        }
        const quote = stack[0];
        if (
          options.callouts &&
          quote?.type === 'blockquote_open' &&
          quote.level === 0 &&
          stack.length === 2 &&
          paragraph?.type === 'paragraph_open' &&
          previous === quote
        ) {
          const match = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/.exec(
            token.content,
          );
          if (match) {
            quote.meta = { ...quote.meta, callout: match[1]!.toLowerCase() };
            token.content = token.content.slice(match[0].length);
          }
        }
      }
      if (token.nesting === 1) stack.push(token);
    }
  });
  if (!layout.renderHtmlBreaks)
    md.core.ruler.after('text_join', 'myeditor_literal_break', (state) => {
      const pending = [...state.tokens];
      while (pending.length) {
        const token = pending.pop()!;
        if (token.children) pending.push(...token.children);
        if (token.type === 'html_inline' && /^<br\s*\/?\s*>$/i.test(token.content)) {
          token.meta = { ...token.meta, originalHtmlBreak: true };
          token.type = 'text';
        }
      }
    });
  let original: readonly PresentationToken[] = [];
  md.core.ruler.before('text_join', 'myeditor_presentation_snapshot', (state) => {
    for (const block of state.tokens) {
      if (block.type === 'html_block' && htmlImage(block.content.trim())) {
        block.type = 'inline';
        const child = new state.Token('html_inline', '', 0);
        child.content = block.content.trim();
        block.children = [child];
      }
      for (const child of block.children ?? []) {
        if (child.type !== 'html_inline') continue;
        const image = htmlImage(child.content);
        if (!image) continue;
        child.type = 'image';
        child.tag = 'img';
        child.attrSet('src', image.source);
        if (image.title) child.attrSet('title', image.title);
        if (image.width) child.attrSet('width', String(image.width));
        const text = new state.Token('text', '', 0);
        text.content = image.alt;
        child.content = image.alt;
        child.children = [text];
      }
    }
    original = presentationTokens(state.tokens);
  });
  const environment: Env = {};
  const tokens = md.parse(source, environment);
  const baseValues = buildExportValues(tokens, layout);
  const presentation = buildExportPresentation(original, layout, baseValues, typography, detailed);
  const headingContainers = new Set(baseValues.headings.map((heading) => heading.id + 1));
  const labels = new Map(
    presentation
      .filter((section) => headingContainers.has(section.id))
      .map((section) => [
        section.id,
        section.runs
          .filter((run) => run.role !== 'comment' && run.role !== 'footnote')
          .map((run) => run.text)
          .join('')
          .replace(/[\t\r\n ]+/g, ' ')
          .trim(),
      ]),
  );
  const values = Object.freeze({
    ...baseValues,
    headings: Object.freeze(
      baseValues.headings.map((heading) =>
        Object.freeze({ ...heading, text: labels.get(heading.id + 1) ?? heading.text }),
      ),
    ),
  });
  return {
    tokens,
    environment,
    syntax: options,
    formatting: layout,
    values,
    typography,
    presentation,
  };
}
