import { tr } from '../i18n';
import type { Text } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { parseDocument } from 'yaml';

export interface MetadataSummary {
  entries: Array<{ key: string; value: string }>;
  count: number;
  title?: string;
  copyImagesTo?: string;
  errors: string[];
  warnings: string[];
}
export interface DocumentMetadataFields {
  readonly summary: MetadataSummary;
  /** Exact logical YAML source including delimiters, comments and ordering. */
  readonly raw: string;
  /** Never enumerate untrusted keys onto an application options object. */
  readonly fields: ReadonlyMap<unknown, unknown>;
}
const cache = new WeakMap<Text, Map<string, DocumentMetadataFields>>();
function summary(value: unknown, seen = new Set<unknown>(), depth = 0): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return value.length > 160 ? value.slice(0, 160) + '…' : value;
  if (typeof value !== 'object') return String(value);
  if (seen.has(value)) return '↻';
  if (depth >= 2)
    return value instanceof Map
      ? tr('{{0} 个字段}', value.size)
      : Array.isArray(value)
        ? tr('[{0} 项]', value.length)
        : '{}';
  seen.add(value);
  const result =
    value instanceof Map
      ? '{' +
        Array.from(value.entries())
          .slice(0, 4)
          .map(
            ([key, item]) => `${summary(key, seen, depth + 1)}: ${summary(item, seen, depth + 1)}`,
          )
          .join(', ') +
        (value.size > 4 ? ', …' : '') +
        '}'
      : Array.isArray(value)
        ? '[' +
          value
            .slice(0, 4)
            .map((item) => summary(item, seen, depth + 1))
            .join(', ') +
          (value.length > 4 ? ', …' : '') +
          ']'
        : '{}';
  seen.delete(value);
  return result.length > 160 ? result.slice(0, 160) + '…' : result;
}

/** Parse data only. No tags execute, no paths are acted on, and source remains authoritative. */
export function metadataSummary(doc: Text, node: SyntaxNode): MetadataSummary {
  return metadataFields(doc, node).summary;
}

export function metadataFields(doc: Text, node: SyntaxNode): DocumentMetadataFields {
  const key = `${node.from}:${node.to}`,
    cached = cache.get(doc)?.get(key);
  if (cached) return cached;
  const body = node.getChild('FrontmatterBody');
  const parsed = parseDocument(body ? doc.sliceString(body.from, body.to) : '', {
    version: '1.2',
    schema: 'core',
    uniqueKeys: true,
    intAsBigInt: true,
  });
  const errors = parsed.errors.map((error) => error.message),
    warnings = parsed.warnings.map((warning) => warning.message);
  let value: unknown;
  if (!errors.length) {
    try {
      value = parsed.toJS({ mapAsMap: true, maxAliasCount: 50 });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  const result: MetadataSummary = { entries: [], count: 0, errors, warnings };
  if (value instanceof Map) {
    result.count = value.size;
    result.entries = Array.from(value.entries())
      .slice(0, 12)
      .map(([key, item]) => ({ key: summary(key), value: summary(item) }));
    if (typeof value.get('title') === 'string') result.title = value.get('title');
    if (typeof value.get('typora-copy-images-to') === 'string')
      result.copyImagesTo = value.get('typora-copy-images-to');
  } else if (value !== undefined && value !== null) {
    result.entries = [{ key: tr('值'), value: summary(value) }];
    result.count = 1;
  }
  const entries = cache.get(doc) ?? new Map<string, DocumentMetadataFields>();
  const record = {
    summary: result,
    raw: doc.sliceString(node.from, node.to),
    fields: value instanceof Map ? value : new Map(),
  };
  entries.set(key, record);
  cache.set(doc, entries);
  return record;
}
