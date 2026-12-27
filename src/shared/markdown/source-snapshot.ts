import { Text } from '@codemirror/state';
import { IterMode, type Tree } from '@lezer/common';
import type { LineEnding, NewlineEntry } from '../contracts';
import { parseLineEndings, serializeLineEndings } from '../eol';
import { createSourceParser } from './source-parser';
import type { SyntaxOptions } from './syntax-options';
import type { FormattingOptions } from './formatting-options';

export interface SourceLeaf {
  readonly kind: 'text' | 'gap';
  readonly from: number;
  readonly to: number;
  readonly text: string;
}
export interface SourceNode {
  readonly kind: 'syntax';
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly parts: readonly SourcePart[];
}
export type SourcePart = SourceNode | SourceLeaf;
export interface SourceSnapshot {
  readonly root: SourceNode;
  readonly newlines: readonly Readonly<NewlineEntry>[];
  readonly defaultLineEnding: LineEnding;
}

/** Complete canonical outer tree only; partial parsing cannot prove source ownership. */
export function sourceTree(doc: Text, tree: Tree): SourceNode {
  if (tree.length !== doc.length) throw new RangeError('A complete source tree is required');
  const cursor = tree.cursor(IterMode.IgnoreMounts);
  type Frame = { name: string; from: number; to: number; position: number; parts: SourcePart[] };
  const frame = (): Frame => ({
    name: cursor.name,
    from: cursor.from,
    to: cursor.to,
    position: cursor.from,
    parts: [],
  });
  const stack: Frame[] = [frame()];
  const leaf = (kind: SourceLeaf['kind'], from: number, to: number): SourceLeaf =>
    Object.freeze({ kind, from, to, text: doc.sliceString(from, to) });
  let entering = true;
  for (;;) {
    const current = stack.at(-1)!;
    if (entering && cursor.firstChild()) {
      if (cursor.from < current.position || cursor.to > current.to)
        throw new RangeError('Overlapping source children');
      if (cursor.from > current.position)
        current.parts.push(leaf('gap', current.position, cursor.from));
      stack.push(frame());
      continue;
    }
    if (!current.parts.length && current.position < current.to)
      current.parts.push(leaf('text', current.position, current.to));
    else if (current.position < current.to)
      current.parts.push(leaf('gap', current.position, current.to));
    const completed: SourceNode = Object.freeze({
      kind: 'syntax',
      name: current.name,
      from: current.from,
      to: current.to,
      parts: Object.freeze(current.parts),
    });
    stack.pop();
    if (!stack.length) return completed;
    const parent = stack.at(-1)!;
    parent.parts.push(completed);
    parent.position = completed.to;
    if (cursor.nextSibling()) {
      if (cursor.from < parent.position || cursor.to > parent.to)
        throw new RangeError('Overlapping source children');
      if (cursor.from > parent.position)
        parent.parts.push(leaf('gap', parent.position, cursor.from));
      stack.push(frame());
      entering = true;
    } else {
      cursor.parent();
      entering = false;
    }
  }
}

export function parseSourceSnapshot(
  source: string,
  syntax?: SyntaxOptions,
  formatting?: Readonly<FormattingOptions>,
): SourceSnapshot {
  const parsed = parseLineEndings(source),
    doc = Text.of(parsed.text.split('\n'));
  const tree = createSourceParser(syntax, formatting).parse(parsed.text);
  return Object.freeze({
    root: sourceTree(doc, tree),
    newlines: Object.freeze(parsed.newlines.map((value) => Object.freeze(value))),
    defaultLineEnding: parsed.defaultLineEnding,
  });
}

/** Reconstruct from the leaf partition, including all syntax gaps; no whole-source fallback. */
export function serializeSourceSnapshot(snapshot: SourceSnapshot): string {
  const { root } = snapshot;
  if (root.kind !== 'syntax' || root.from !== 0 || !Number.isSafeInteger(root.to) || root.to < 0)
    throw new RangeError('Invalid source root');
  const stack: Array<{ node: SourceNode; next: number; position: number }> = [
    { node: root, next: 0, position: 0 },
  ];
  const chunks: string[] = [];
  const seen = new Set<SourceNode>([root]);
  while (stack.length) {
    const frame = stack.at(-1)!;
    if (frame.next === frame.node.parts.length) {
      if (frame.position !== frame.node.to) throw new RangeError('Source partition has a gap');
      stack.pop();
      continue;
    }
    const part = frame.node.parts[frame.next++];
    if (!part) throw new RangeError('Invalid source part');
    if (
      !Number.isSafeInteger(part.from) ||
      !Number.isSafeInteger(part.to) ||
      part.from !== frame.position ||
      part.to < part.from ||
      part.to > frame.node.to
    )
      throw new RangeError('Source partition is not contiguous');
    frame.position = part.to;
    if (part.kind === 'syntax') {
      if (seen.has(part)) throw new RangeError('Source nodes cannot be reused or cyclic');
      seen.add(part);
      stack.push({ node: part, next: 0, position: part.from });
    } else {
      if (
        !['text', 'gap'].includes(part.kind) ||
        typeof part.text !== 'string' ||
        part.text.length !== part.to - part.from
      )
        throw new RangeError('Invalid source leaf');
      chunks.push(part.text);
    }
  }
  return serializeLineEndings(chunks.join(''), snapshot.newlines, snapshot.defaultLineEnding);
}
