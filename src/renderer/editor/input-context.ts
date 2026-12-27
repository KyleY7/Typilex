import type { EditorState } from '@codemirror/state';
import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { IterMode, type SyntaxNode } from '@lezer/common';

const opaque = new Set([
  'FencedCode',
  'CodeBlock',
  'InlineCode',
  'HTMLBlock',
  'HTMLTag',
  'Comment',
  'CommentBlock',
  'Frontmatter',
  'BlockMath',
  'InlineMath',
  'LinkReference',
  'Autolink',
  'URL',
  'LinkTitle',
]);
export function proseAt(state: EditorState, position: number): boolean {
  if (!syntaxTreeAvailable(state, position)) return false;
  for (
    let node: SyntaxNode | null = syntaxTree(state).cursorAt(
      position,
      -1,
      IterMode.IgnoreMounts,
    ).node;
    node;
    node = node.parent
  )
    if (opaque.has(node.name)) return false;
  return true;
}
export function escapedAt(state: EditorState, position: number): boolean {
  let count = 0;
  for (let at = position - 1; at >= 0 && state.doc.sliceString(at, at + 1) === '\\'; at--) count++;
  return count % 2 === 1;
}

/** Return the continuation prefix of an actual fence, preserving quotes and list columns. */
export function fencePrefixAt(state: EditorState, position: number): string | undefined {
  if (!syntaxTreeAvailable(state, position)) return;
  let fence: SyntaxNode | null = syntaxTree(state).cursorAt(
    position,
    1,
    IterMode.IgnoreMounts,
  ).node;
  while (fence && fence.name !== 'FencedCode') fence = fence.parent;
  if (!fence || fence.from !== position) return;
  const line = state.doc.lineAt(position),
    prefix = state.doc.sliceString(line.from, position).split('');
  for (let parent = fence.parent; parent; parent = parent.parent) {
    if (parent.name !== 'ListItem') continue;
    const mark = parent.getChild('ListMark');
    if (mark)
      for (let at = Math.max(line.from, mark.from); at < Math.min(position, mark.to); at++)
        prefix[at - line.from] = ' ';
  }
  return prefix.join('');
}
