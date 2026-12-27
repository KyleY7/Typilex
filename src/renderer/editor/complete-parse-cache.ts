import { DocInput } from '@codemirror/language';
import type { Text } from '@codemirror/state';
import type { MarkdownParser } from '@lezer/markdown';
import type { PartialParse, Tree } from '@lezer/common';

export interface CompleteParseCacheLimits {
  maxEntries?: number;
  maxTextUnits?: number;
  minCacheLength?: number;
}

export interface CompleteParseCacheStats {
  readonly enabled: boolean;
  readonly hits: number;
  readonly misses: number;
  readonly bypasses: number;
  readonly delegations: number;
  readonly evictions: number;
  readonly entries: number;
  readonly retainedTextUnits: number;
}

const snapshots = new WeakMap<MarkdownParser, () => CompleteParseCacheStats>();

export function completeParseCacheStats(
  parser: MarkdownParser,
): CompleteParseCacheStats | undefined {
  return snapshots.get(parser)?.();
}

function limit(value: number | undefined, fallback: number, name: string): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < 0)
    throw new RangeError(`${name} must be a nonnegative safe integer`);
  return result;
}

/** Private proven grammar only; unresolved mixed languages return an undefined version. */
export function cacheCompleteParses(
  parser: MarkdownParser,
  enabled: boolean,
  limits: CompleteParseCacheLimits = {},
  version: () => number | undefined = () => 0,
): void {
  const maxEntries = limit(limits.maxEntries, 2, 'maxEntries');
  const maxTextUnits = limit(limits.maxTextUnits, 1_048_576, 'maxTextUnits');
  const minCacheLength = limit(limits.minCacheLength, 4096, 'minCacheLength');
  const entries: Array<{ doc: Text; tree: Tree; version: number }> = [];
  let retainedTextUnits = 0;
  let hits = 0;
  let misses = 0;
  let bypasses = 0;
  let delegations = 0;
  let evictions = 0;
  snapshots.set(parser, () =>
    Object.freeze({
      enabled,
      hits,
      misses,
      bypasses,
      delegations,
      evictions,
      entries: entries.length,
      retainedTextUnits,
    }),
  );
  const original = parser.createParse;
  parser.createParse = function (input, fragments, ranges): PartialParse {
    const doc = input instanceof DocInput ? input.doc : undefined;
    const grammarVersion = version();
    const eligible =
      enabled &&
      grammarVersion !== undefined &&
      maxEntries > 0 &&
      doc !== undefined &&
      doc.length >= minCacheLength &&
      doc.length <= maxTextUnits &&
      ranges.length === 1 &&
      ranges[0].from === 0 &&
      ranges[0].to === doc.length;
    if (!eligible) {
      bypasses++;
      delegations++;
      return original.call(this, input, fragments, ranges);
    }
    const found = entries.find((entry) => entry.version === grammarVersion && entry.doc.eq(doc));
    if (found) {
      entries.splice(entries.indexOf(found), 1);
      entries.push(found);
    } else misses++;
    let inner: PartialParse | undefined;
    let stoppedAt: number | null = null;
    let completed: Tree | undefined;
    const delegate = () => {
      if (!inner) {
        delegations++;
        inner = original.call(this, input, fragments, ranges);
        if (stoppedAt !== null) inner.stopAt(stoppedAt);
      }
      return inner;
    };
    return {
      get parsedPos() {
        return completed ? doc.length : (inner?.parsedPos ?? 0);
      },
      get stoppedAt() {
        return stoppedAt;
      },
      stopAt(position) {
        if (stoppedAt !== null && position > stoppedAt)
          throw new RangeError('Cannot increase a partial parse stop position');
        stoppedAt = position;
        if (inner) inner.stopAt(position);
      },
      advance() {
        if (completed) return completed;
        if (
          found &&
          version() === grammarVersion &&
          (stoppedAt === null || stoppedAt === doc.length)
        ) {
          hits++;
          completed = found.tree;
          return completed;
        }
        const parse = delegate();
        const tree = parse.advance();
        if (
          tree &&
          stoppedAt === null &&
          parse.stoppedAt === null &&
          parse.parsedPos >= doc.length &&
          tree.length === doc.length &&
          grammarVersion !== undefined &&
          version() === grammarVersion
        ) {
          completed = tree;
          const duplicate = entries.findIndex((entry) => entry.doc.eq(doc));
          if (duplicate >= 0) {
            retainedTextUnits -= entries[duplicate].doc.length;
            entries.splice(duplicate, 1);
          }
          while (entries.length >= maxEntries || retainedTextUnits + doc.length > maxTextUnits) {
            const oldest = entries.shift();
            if (!oldest) break;
            retainedTextUnits -= oldest.doc.length;
            evictions++;
          }
          entries.push({ doc, tree, version: grammarVersion });
          retainedTextUnits += doc.length;
        }
        return tree;
      },
    };
  };
}
