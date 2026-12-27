import type { MarkdownExtension } from '@lezer/markdown';
import { extendedInlineSyntax } from './inline-syntax';
import { referenceCandidates } from './reference-syntax';
import { footnoteSyntax } from './footnote-syntax';
import { frontmatterSyntax, tocSyntax } from './document-syntax';
import { blockMathSyntax, inlineMathSyntax } from './math-syntax';
import { trackBlockLookahead } from './block-lookahead';
import { emojiSyntax } from './emoji-syntax';
import { gfmShortDelimiterTable } from './gfm-table-syntax';

/** Install before any mixed-language wrappers so public BlockContext is observed. */
export function fixedBlockGrammar(removed: ReadonlySet<string>): MarkdownExtension {
  return [
    ...(removed.has('Frontmatter') ? [] : [frontmatterSyntax]),
    ...(removed.has('BlockMath') ? [] : [blockMathSyntax]),
    trackBlockLookahead,
  ];
}
/** Same fixed additions for editing and explicit source snapshots; no mutable preferences. */
export function fixedInlineGrammar(removed: ReadonlySet<string>): MarkdownExtension {
  return [
    ...(removed.has('Emoji') ? [] : [emojiSyntax]),
    ...(removed.has('InlineMath') ? [] : [inlineMathSyntax]),
    ...(removed.has('TableOfContents') ? [] : [tocSyntax]),
    ...(removed.has('FootnoteDefinition') || removed.has('FootnoteReference')
      ? []
      : [footnoteSyntax]),
    ...(removed.has('Link') || removed.has('LinkEnd') || removed.has('ReferenceEnd')
      ? []
      : [referenceCandidates]),
    ...(removed.has('Table') ? [] : [gfmShortDelimiterTable]),
    ...extendedInlineSyntax.filter(
      (spec) => !spec.parseInline?.some((parser) => removed.has(parser.name)),
    ),
  ];
}
