import { parser, GFM, Subscript, Superscript, Emoji, type MarkdownParser } from '@lezer/markdown';
import { defaultSyntaxOptions, syntaxConfiguration, type SyntaxOptions } from './syntax-options';
import { defaultFormattingOptions, type FormattingOptions } from './formatting-options';
import { syntaxRemovals } from './inline-syntax';
import { fixedBlockGrammar, fixedInlineGrammar } from './fixed-grammar';
import { preserveBlockLookahead } from './block-lookahead';

/** Full parse at explicit boundaries only. No CM language, DOM, mixed trees or input caches. */
export function createSourceParser(
  syntax: SyntaxOptions = defaultSyntaxOptions,
  formatting: Readonly<FormattingOptions> = defaultFormattingOptions,
): MarkdownParser {
  const configuration = syntaxConfiguration(syntax, formatting),
    removed = syntaxRemovals(configuration);
  const base = parser.configure([GFM, Subscript, Superscript, Emoji, fixedBlockGrammar(removed)]);
  const result = base.configure([fixedInlineGrammar(removed), configuration ?? []]);
  preserveBlockLookahead(result);
  return result;
}
