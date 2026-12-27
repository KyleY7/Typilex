import type { ChangeDesc, RangeSet, RangeValue, Text } from '@codemirror/state';
import { IterMode, type SyntaxNode, type Tree } from '@lezer/common';
import type { SourceRange } from './inline-types';

export function mergeSemanticRanges(ranges: readonly SourceRange[], length: number): SourceRange[] {
  const result: SourceRange[] = [];
  for (const input of [...ranges].sort((a, b) => a.from - b.from || a.to - b.to)) {
    const range = { from: Math.max(0, input.from), to: Math.min(length, input.to) };
    if (range.to < range.from) continue;
    const last = result.at(-1);
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else result.push(range);
  }
  return result;
}

function blocks(doc: Text, tree: Tree, queries: readonly SourceRange[]): SourceRange[] {
  const ranges: SourceRange[] = [];
  for (const query of queries)
    tree.iterate({
      from: query.from,
      to: query.to,
      enter(node) {
        if (node.name === 'Document') return;
        ranges.push({
          from: doc.lineAt(node.from).from,
          to: doc.lineAt(Math.min(doc.length, node.to)).to,
        });
        return false;
      },
    });
  return mergeSemanticRanges(ranges, doc.length);
}

function paragraph(tree: Tree, position: number, bias: -1 | 1 = -1): SyntaxNode | undefined {
  for (
    let node: SyntaxNode | null = tree.cursorAt(position, bias, IterMode.IgnoreMounts).node;
    node;
    node = node.parent
  ) {
    if (node.name === 'Paragraph') return node;
    if (['FencedCode', 'CodeBlock', 'HTMLBlock', 'Frontmatter', 'BlockMath'].includes(node.name))
      return;
  }
}
/** Word-only edits cannot change block delimiters; every container boundary must also agree. */
export function unchangedListStructureRanges(
  oldDoc: Text,
  oldTree: Tree,
  doc: Text,
  tree: Tree,
  changes: ChangeDesc,
  allowParagraphEdges = false,
): SourceRange[] | undefined {
  const ranges: SourceRange[] = [];
  let valid = true;
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    if (!valid) return;
    if (
      !/^[a-z0-9]*$/i.test(oldDoc.sliceString(fromA, toA)) ||
      !/^[a-z0-9]*$/i.test(doc.sliceString(fromB, toB))
    ) {
      valid = false;
      return;
    }
    const before =
        paragraph(oldTree, fromA) ??
        (allowParagraphEdges ? paragraph(oldTree, fromA, 1) : undefined),
      after =
        paragraph(tree, fromB) ?? (allowParagraphEdges ? paragraph(tree, fromB, 1) : undefined);
    if (
      !before ||
      !after ||
      (allowParagraphEdges ? fromA < before.from : fromA <= before.from) ||
      (allowParagraphEdges ? toA > before.to : toA >= before.to) ||
      (allowParagraphEdges ? fromB < after.from : fromB <= after.from) ||
      (allowParagraphEdges ? toB > after.to : toB >= after.to)
    ) {
      valid = false;
      return;
    }
    let left: SyntaxNode | null = before,
      right: SyntaxNode | null = after,
      scope: SyntaxNode | undefined;
    while (left && right) {
      if (
        left.name !== right.name ||
        changes.mapPos(left.from, -1) !== right.from ||
        changes.mapPos(left.to, 1) !== right.to
      ) {
        valid = false;
        return;
      }
      if (
        left !== before &&
        !['ListItem', 'BulletList', 'OrderedList', 'Document'].includes(left.name)
      ) {
        valid = false;
        return;
      }
      if (!scope && right.name === 'ListItem') scope = right;
      left = left.parent;
      right = right.parent;
    }
    if (left || right || !scope) {
      valid = false;
      return;
    }
    ranges.push({ from: doc.lineAt(scope.from).from, to: doc.lineAt(scope.to).to });
  });
  return valid && ranges.length ? mergeSemanticRanges(ranges, doc.length) : undefined;
}

/** Old fence/container spans seed their complete new blocks, including boundary neighbors. */
export function changedSemanticRanges(
  oldDoc: Text,
  oldTree: Tree,
  doc: Text,
  tree: Tree,
  changes: ChangeDesc,
  completeFixedTrees = false,
): SourceRange[] {
  if (completeFixedTrees && oldTree.length === oldDoc.length && tree.length === doc.length) {
    const local = unchangedListStructureRanges(oldDoc, oldTree, doc, tree, changes);
    if (local) return local;
  }
  const oldQueries: SourceRange[] = [],
    newQueries: SourceRange[] = [];
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    oldQueries.push({ from: Math.max(0, fromA - 1), to: Math.min(oldDoc.length, toA + 1) });
    newQueries.push({ from: Math.max(0, fromB - 1), to: Math.min(doc.length, toB + 1) });
  });
  const mappedOld = blocks(oldDoc, oldTree, oldQueries).map((range) => ({
    from: changes.mapPos(range.from, -1),
    to: changes.mapPos(range.to, 1),
  }));
  return mergeSemanticRanges(
    [...mappedOld, ...blocks(doc, tree, [...newQueries, ...mappedOld])],
    doc.length,
  );
}

export function removeSemanticRanges<T extends RangeValue>(
  set: RangeSet<T>,
  ranges: readonly SourceRange[],
  parsedTo: number,
): RangeSet<T> {
  let result = set;
  if (ranges.length) {
    let from = Number.POSITIVE_INFINITY,
      to = 0;
    for (const range of ranges) {
      from = Math.min(from, range.from);
      to = Math.max(to, range.to);
    }
    result = result.update({
      filterFrom: Math.max(0, from - 1),
      filterTo: to + 1,
      filter: (from, to) =>
        from < to && !ranges.some((range) => from <= range.to && to >= range.from),
    });
  }
  return result.update({ filterFrom: parsedTo, filter: (from, to) => from < to && to <= parsedTo });
}
