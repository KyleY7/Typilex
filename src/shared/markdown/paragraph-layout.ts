import type { Text } from '@codemirror/state';
import { IterMode, type SyntaxNode, type Tree } from '@lezer/common';
import type { InlineSemanticSpan } from './inline-projection';
import type { SourceRange } from './inline-types';

const opaque = new Set([
  'InlineCode',
  'InlineMath',
  'HTMLTag',
  'Comment',
  'ProcessingInstruction',
  'HardBreak',
  'Autolink',
  'URL',
  'LinkTitle',
  'Image',
]);
/** Exact physical LF positions belonging to prose rather than code, syntax or hard breaks. */
export function paragraphSoftBreaks(
  doc: Text,
  root: SyntaxNode,
  spans: readonly InlineSemanticSpan[],
): SourceRange[] {
  if (
    !['Paragraph', 'Task', 'SetextHeading1', 'SetextHeading2'].includes(root.name) ||
    doc.lineAt(root.from).number === doc.lineAt(root.to).number
  )
    return [];
  const blocked: SourceRange[] = [];
  const walk = (node: SyntaxNode): void => {
    if (opaque.has(node.name)) {
      blocked.push({ from: node.from, to: node.to });
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) walk(child);
  };
  walk(root);
  for (const span of spans) {
    blocked.push(...span.hidden);
    if (
      span.widget ||
      span.kind === 'comment' ||
      span.mark?.style === 'code' ||
      span.mark?.style === 'keyboard'
    )
      blocked.push({ from: span.from, to: span.to });
  }
  blocked.sort((a, b) => a.from - b.from || b.to - a.to);
  const result: SourceRange[] = [],
    text = doc.sliceString(root.from, root.to);
  let index = 0,
    blockedTo = -1;
  for (const match of text.matchAll(/\n/g)) {
    const from = root.from + match.index;
    while (index < blocked.length && blocked[index]!.from <= from)
      blockedTo = Math.max(blockedTo, blocked[index++]!.to);
    if (blockedTo <= from) result.push({ from, to: from + 1 });
  }
  return result;
}
/** First physical lines of ordinary document paragraphs; structural containers keep their layout. */
export function paragraphIndentPositions(
  doc: Text,
  tree: Tree,
  ranges: readonly SourceRange[],
  parsedTo = doc.length,
): number[] {
  const positions = new Set<number>();
  for (const range of ranges)
    tree.iterate({
      from: range.from,
      to: range.to,
      mode: IterMode.IgnoreMounts,
      enter(node) {
        if (
          node.name === 'Paragraph' &&
          node.node.parent?.name === 'Document' &&
          node.to <= parsedTo
        )
          positions.add(doc.lineAt(node.from).from);
        if (node.name !== 'Document') return false;
      },
    });
  return [...positions].sort((a, b) => a - b);
}
