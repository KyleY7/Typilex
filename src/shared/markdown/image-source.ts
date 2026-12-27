import type { Text } from '@codemirror/state';
import { codeSpanSource } from './code-span-source';
import type { SyntaxNode } from '@lezer/common';
import type { SourceRange } from './inline-types';
import { inlineNodeSemantics } from './inline-semantics';
import {
  decodeLinkText,
  logicalReferenceText,
  referenceUse,
  type ReferenceIndex,
} from './references';

export interface ImageSource extends SourceRange {
  source: string;
  alt: string;
  title?: string;
  reference?: string;
}

/** Plain alt text follows parsed inline structure, without evaluating HTML or math. */
function altText(
  doc: Text,
  node: SyntaxNode,
  from: number,
  to: number,
  refs?: ReferenceIndex,
): string {
  const edits: Array<SourceRange & { text: string }> = [];
  const visit = (part: SyntaxNode): void => {
    if (part.to <= from || part.from >= to) return;
    if (part.name === 'Image') {
      const nested = imageSource(doc, part, refs);
      if (nested) {
        edits.push({ from: part.from, to: part.to, text: nested.alt });
        return;
      }
    }
    if (part.name === 'HTMLTag' || part.name === 'Comment') {
      edits.push({ from: part.from, to: part.to, text: '' });
      return;
    }
    if (part.name === 'QuoteMark' || part.name === 'FootnoteIndent') {
      const end =
        part.to +
        (part.name === 'QuoteMark' && /^[ \t]$/.test(doc.sliceString(part.to, part.to + 1))
          ? 1
          : 0);
      edits.push({
        from: Math.max(from, doc.lineAt(part.from).from),
        to: Math.min(to, end),
        text: '',
      });
      return;
    }
    if (part.name === 'InlineCode') {
      const code = codeSpanSource(doc, part);
      if (code) {
        edits.push({ from: part.from, to: part.to, text: code.text });
        return;
      }
    }
    if (part.name === 'Entity' || part.name === 'Escape') {
      edits.push({
        from: part.from,
        to: part.to,
        text: decodeLinkText(doc.sliceString(part.from, part.to)),
      });
      return;
    }
    const semantic = inlineNodeSemantics(doc, part, refs);
    if (semantic) edits.push(...semantic.hidden.map((range) => ({ ...range, text: '' })));
    for (let child = part.firstChild; child; child = child.nextSibling) visit(child);
  };
  for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
  edits.sort((a, b) => a.from - b.from || b.to - a.to);
  let position = from,
    result = '';
  for (const edit of edits) {
    if (edit.from < position || edit.to > to) continue;
    result += doc.sliceString(position, edit.from) + edit.text;
    position = edit.to;
  }
  return (result + doc.sliceString(position, to)).replace(/[\r\n]/g, ' ');
}

/** A complete parser-owned Image is the only authority for image boundaries. */
export function imageSource(
  doc: Text,
  node: SyntaxNode,
  refs?: ReferenceIndex,
): ImageSource | undefined {
  if (node.name !== 'Image') return;
  const candidate = referenceUse(doc, node);
  if (candidate) {
    const definition = refs?.definition(candidate.label);
    if (!definition) return;
    return {
      from: node.from,
      to: node.to,
      source: definition.href,
      alt: altText(doc, node, candidate.textFrom, candidate.textTo, refs),
      ...(definition.title === undefined ? {} : { title: definition.title }),
      reference: candidate.label,
    };
  }
  const children: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) children.push(child);
  if (children.some((child) => child.name === 'LinkLabel')) return;
  const marks = children.filter((child) => child.name === 'LinkMark');
  if (marks.length !== 4) return;
  const [open, close, destinationOpen, destinationClose] = marks;
  if (
    !open ||
    !close ||
    !destinationOpen ||
    !destinationClose ||
    doc.sliceString(open.from, open.to) !== '![' ||
    doc.sliceString(close.from, close.to) !== ']' ||
    doc.sliceString(destinationOpen.from, destinationOpen.to) !== '(' ||
    doc.sliceString(destinationClose.from, destinationClose.to) !== ')'
  )
    return;
  const url = children.find((child) => child.name === 'URL'),
    title = children.find((child) => child.name === 'LinkTitle');
  let source = url ? logicalReferenceText(doc, node, url) : '';
  if (source.startsWith('<') && source.endsWith('>')) source = source.slice(1, -1);
  return {
    from: node.from,
    to: node.to,
    source: decodeLinkText(source),
    alt: altText(doc, node, open.to, close.from, refs),
    ...(title
      ? { title: decodeLinkText(logicalReferenceText(doc, node, title).slice(1, -1)) }
      : {}),
  };
}
