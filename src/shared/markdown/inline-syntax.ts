import {
  Subscript,
  Superscript,
  type MarkdownConfig,
  type MarkdownExtension,
  type DelimiterType,
} from '@lezer/markdown';
import { tags } from '@lezer/highlight';

const highlightDelimiter: DelimiterType = { resolve: 'Highlight', mark: 'HighlightMark' };
const highlight: MarkdownConfig = {
  defineNodes: [
    { name: 'Highlight', style: tags.special(tags.content) },
    { name: 'HighlightMark', style: tags.processingInstruction },
  ],
  parseInline: [
    {
      name: 'Highlight',
      parse(cx, next, position) {
        if (
          next !== 61 ||
          cx.char(position + 1) !== 61 ||
          cx.char(position - 1) === 61 ||
          cx.char(position + 2) === 61
        )
          return -1;
        const before = cx.slice(Math.max(cx.offset, position - 1), position);
        const after = cx.slice(position + 2, Math.min(cx.end, position + 3));
        return cx.addDelimiter(
          highlightDelimiter,
          position,
          position + 2,
          !!after && !/\s/.test(after),
          !!before && !/\s/.test(before),
        );
      },
    },
  ],
};

/** Fixed, pure grammar additions; no document/global preferences are read while parsing. */
export const extendedInlineSyntax = [highlight, Subscript, Superscript] as const;

/** Lezer removes existing parsers before adding extensions in one configure call. */
export function syntaxRemovals(extension?: MarkdownExtension): ReadonlySet<string> {
  const removed = new Set<string>();
  const visit = (value: MarkdownExtension): void => {
    if (Array.isArray(value)) for (const child of value) visit(child);
    else for (const name of (value as MarkdownConfig).remove ?? []) removed.add(name);
  };
  if (extension) visit(extension);
  return removed;
}
