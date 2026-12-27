import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { Language, type LanguageSupport } from '@codemirror/language';
import { MarkdownParser, type Element } from '@lezer/markdown';
import { cacheCompleteParses, type CompleteParseCacheLimits } from './complete-parse-cache';
import { syntaxRemovals } from '../../shared/markdown/inline-syntax';
import { fixedBlockGrammar, fixedInlineGrammar } from '../../shared/markdown/fixed-grammar';
import { preserveBlockLookahead } from '../../shared/markdown/block-lookahead';
import { codeLanguageRegistry } from './code-languages';
import { isControlledInlineConfiguration } from '../../shared/markdown/syntax-options';

type MarkdownSupportConfig = NonNullable<Parameters<typeof markdown>[0]>;

export interface InlineCacheLimits {
  maxEntries?: number;
  maxTextUnits?: number;
  minCacheLength?: number;
}

export interface InlineCacheStats {
  readonly enabled: boolean;
  readonly hits: number;
  readonly misses: number;
  readonly bypasses: number;
  readonly fastPaths: number;
  readonly delegations: number;
  readonly evictions: number;
  readonly entries: number;
  readonly retainedTextUnits: number;
}

interface CacheEntry {
  text: string;
  offset: number;
  elements: Element[];
}

const snapshots = new WeakMap<MarkdownParser, () => InlineCacheStats>();
const fixedGrammarParsers = new WeakSet<MarkdownParser>();

/** Fixed outer Markdown decisions; mixed-language tree reuse also checks its load generation. */
export function isFixedMarkdownGrammar(parser: unknown): parser is MarkdownParser {
  return parser instanceof MarkdownParser && fixedGrammarParsers.has(parser);
}

/** Internal diagnostics only; no editor, window, or IPC API is added. */
export function inlineParserCacheStats(parser: MarkdownParser): InlineCacheStats | undefined {
  return snapshots.get(parser)?.();
}

function limit(value: number | undefined, fallback: number, name: string): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 0)
    throw new RangeError(`${name} must be a nonnegative safe integer`);
  return result;
}

/** Preserve the full CM Markdown configuration, then enhance its private instance. */
export function createMarkdownSupport(
  config: MarkdownSupportConfig = {},
  limits: InlineCacheLimits = {},
  completeLimits: CompleteParseCacheLimits = {},
): LanguageSupport {
  const maxEntries = limit(limits.maxEntries, 32, 'maxEntries');
  const maxTextUnits = limit(limits.maxTextUnits, 1_048_576, 'maxTextUnits');
  const minCacheLength = limit(limits.minCacheLength, 256, 'minCacheLength');
  const base = config.base ?? markdownLanguage;
  const removed = syntaxRemovals(config.extensions);
  // Install the lookahead wrapper before mixed-language wrappers are composed.
  // It receives the public BlockContext directly, without unwrapping internals.
  const grammarBase =
    base === markdownLanguage && base.parser instanceof MarkdownParser
      ? new Language(base.data, base.parser.configure(fixedBlockGrammar(removed)), [], 'markdown')
      : base;
  const fixedAdditions = fixedInlineGrammar(removed);
  const support = markdown({
    ...config,
    base: grammarBase,
    extensions:
      base === markdownLanguage ? [fixedAdditions, config.extensions ?? []] : config.extensions,
  });
  const parser = support.language.parser;
  if (!(parser instanceof MarkdownParser)) throw new TypeError('Markdown parser required');

  // Custom grammar may interpret ordinary letters or depend on external state.
  // Immutable in-app plans only remove inline syntax or handle '<'. The plain
  // alphabet below cannot trigger those handlers. Arbitrary callers still bypass.
  const enabled =
    base === markdownLanguage &&
    (config.extensions === undefined || isControlledInlineConfiguration(config.extensions));
  const fixedCompleteGrammar =
    enabled &&
    config.extensions === undefined &&
    (config.codeLanguages === undefined || config.codeLanguages === codeLanguageRegistry.resolve) &&
    config.defaultCodeLanguage === undefined &&
    config.htmlTagLanguage === undefined;
  if (fixedCompleteGrammar) fixedGrammarParsers.add(parser);
  const original = parser.parseInline;
  const byText = new Map<string, Map<number, CacheEntry>>();
  const recent = new Map<CacheEntry, undefined>();
  let retainedTextUnits = 0;
  let hits = 0;
  let misses = 0;
  let bypasses = 0;
  let fastPaths = 0;
  let delegations = 0;
  let evictions = 0;

  snapshots.set(parser, () =>
    Object.freeze({
      enabled,
      hits,
      misses,
      bypasses,
      fastPaths,
      delegations,
      evictions,
      entries: recent.size,
      retainedTextUnits,
    }),
  );

  parser.parseInline = (text, offset) => {
    // This fixed alphabet has no inline delimiters. GFM's bare www. links are
    // the exception; CR/LF must still delegate because they can create breaks.
    if (
      enabled &&
      /^[\p{L}\p{N}\p{M} \t"'.,;!?()“”‘’«»‹›—–…-]*$/u.test(text) &&
      !/www\./i.test(text)
    ) {
      fastPaths++;
      return [];
    }
    const cacheable =
      enabled && maxEntries > 0 && text.length >= minCacheLength && text.length <= maxTextUnits;
    if (cacheable) {
      const found = byText.get(text)?.get(offset);
      if (found) {
        hits++;
        recent.delete(found);
        recent.set(found, undefined);
        return found.elements.slice();
      }
      misses++;
    } else bypasses++;

    delegations++;
    const elements = original.call(parser, text, offset);
    if (!cacheable) return elements;
    while (recent.size >= maxEntries || retainedTextUnits + text.length > maxTextUnits) {
      const oldest = recent.keys().next().value;
      if (!oldest) break;
      recent.delete(oldest);
      const offsets = byText.get(oldest.text)!;
      offsets.delete(oldest.offset);
      if (!offsets.size) byText.delete(oldest.text);
      retainedTextUnits -= oldest.text.length;
      evictions++;
    }
    const entry = { text, offset, elements: elements.slice() };
    const offsets = byText.get(text) ?? new Map<number, CacheEntry>();
    offsets.set(offset, entry);
    byText.set(text, offsets);
    recent.set(entry, undefined);
    retainedTextUnits += text.length;
    return elements;
  };
  if (base === markdownLanguage) preserveBlockLookahead(parser);
  cacheCompleteParses(
    parser,
    fixedCompleteGrammar,
    completeLimits,
    config.codeLanguages === codeLanguageRegistry.resolve
      ? codeLanguageRegistry.cacheVersion
      : undefined,
  );
  return support;
}
