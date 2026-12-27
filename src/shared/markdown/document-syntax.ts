import { BlockContext, type MarkdownConfig } from '@lezer/markdown';
import type { Input } from '@lezer/common';
import { tags } from '@lezer/highlight';
import { recordBlockLookahead } from './block-lookahead';

export interface SourceLine {
  from: number;
  to: number;
  next: number;
  text: string;
}
interface FrontmatterSpan {
  to: number;
  openTo: number;
  bodyFrom: number;
  closeFrom: number;
}

export function sourceLine(input: Input, from: number): SourceLine {
  let position = from,
    text = '';
  while (position < input.length) {
    const chunk = input.chunk(position);
    if (!chunk.length) break;
    const end = chunk.indexOf('\n');
    if (end >= 0)
      return {
        from,
        to: position + end,
        next: position + end + 1,
        text: text + chunk.slice(0, end),
      };
    text += chunk;
    position += chunk.length;
  }
  return { from, to: position, next: position, text };
}

function frontmatterSpan(input: Input, unclosed: () => void): FrontmatterSpan | undefined {
  if (!/^\uFEFF?---(?:[ \t\r\n]|$)/.test(input.read(0, Math.min(input.length, 5)))) return;
  const opening = sourceLine(input, 0);
  if (!/^\uFEFF?---[ \t\r]*$/.test(opening.text) || opening.next === opening.to) return;
  let position = opening.next;
  while (position < input.length) {
    const line = sourceLine(input, position);
    if (/^(?:---|\.\.\.)[ \t\r]*$/.test(line.text))
      return { to: line.to, openTo: opening.to, bodyFrom: opening.next, closeFrom: line.from };
    if (line.next <= position) break;
    position = line.next;
  }
  unclosed();
  return;
}

const spans = new WeakMap<BlockContext, FrontmatterSpan>();

/** Look ahead through the public Input before consuming a complete, root-only fence. */
export const frontmatterSyntax: MarkdownConfig = {
  defineNodes: [
    { name: 'Frontmatter', block: true },
    { name: 'FrontmatterMark', style: tags.processingInstruction },
    { name: 'FrontmatterBody', style: tags.meta },
  ],
  wrap(inner, input, _fragments, ranges) {
    if (inner instanceof BlockContext && ranges[0]?.from === 0) {
      const span = frontmatterSpan(input, () => recordBlockLookahead(inner, 0, input.length, true));
      if (span && ranges[0].to >= span.to) spans.set(inner, span);
    }
    return inner;
  },
  parseBlock: [
    {
      name: 'Frontmatter',
      before: 'HorizontalRule',
      parse(cx, line) {
        const span = spans.get(cx);
        if (
          !span ||
          cx.lineStart !== 0 ||
          line.basePos !== 0 ||
          cx.parentType().name !== 'Document'
        )
          return false;
        const children = [cx.elt('FrontmatterMark', 0, span.openTo)];
        if (span.bodyFrom < span.closeFrom)
          children.push(cx.elt('FrontmatterBody', span.bodyFrom, span.closeFrom));
        children.push(cx.elt('FrontmatterMark', span.closeFrom, span.to));
        while (cx.lineStart < span.closeFrom && cx.nextLine()) {
          /* validated closing line */
        }
        cx.nextLine();
        cx.addElement(cx.elt('Frontmatter', 0, span.to, children));
        return true;
      },
    },
  ],
};

export const tocSyntax: MarkdownConfig = {
  defineNodes: [{ name: 'TableOfContents', block: true, style: tags.processingInstruction }],
  parseBlock: [
    {
      name: 'TableOfContents',
      before: 'LinkReference',
      parse(cx, line) {
        if (
          line.indent >= line.baseIndent + 4 ||
          !/^\[toc\][ \t]*$/i.test(line.text.slice(line.pos))
        )
          return false;
        const from = cx.lineStart + line.pos,
          to = cx.lineStart + line.text.length;
        cx.nextLine();
        cx.addElement(cx.elt('TableOfContents', from, to));
        return true;
      },
    },
  ],
};
