import {
  ChangeSet,
  RangeSet,
  RangeValue,
  type ChangeDesc,
  type Range,
  type Text,
} from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';
import type { SourceRange } from './inline-types';
import { changedSemanticRanges, removeSemanticRanges } from './semantic-ranges';
import { semanticTargetsMayExist } from './semantic-targets';

export type CalloutType = 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION';
export interface CalloutContext extends SourceRange {
  type: CalloutType;
  marker: SourceRange;
}
export const calloutLabels: Readonly<Record<CalloutType, { text: string; icon: string }>> =
  Object.freeze({
    NOTE: { text: 'Note', icon: 'ⓘ' },
    TIP: { text: 'Tip', icon: '◇' },
    IMPORTANT: { text: 'Important', icon: '!' },
    WARNING: { text: 'Warning', icon: '⚠' },
    CAUTION: { text: 'Caution', icon: '⊗' },
  });

/** GitHub alerts start with a dedicated marker line in a top-level blockquote. */
export function calloutContext(
  doc: Text,
  node: SyntaxNode,
  parsedTo = doc.length,
): CalloutContext | undefined {
  let root: SyntaxNode | null = node;
  while (root && !(root.name === 'Blockquote' && root.parent?.name === 'Document'))
    root = root.parent;
  if (!root || root.to > parsedTo || (root.to >= parsedTo && parsedTo < doc.length)) return;
  let first = root.firstChild;
  while (first?.name === 'QuoteMark') first = first.nextSibling;
  if (first?.name !== 'Paragraph') return;
  const line = doc.lineAt(root.from);
  if (doc.lineAt(first.from).from !== line.from) return;
  if (!/^[ \t]{0,3}>[ \t]*$/.test(doc.sliceString(line.from, first.from))) return;
  const marker = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t\r]*$/.exec(
    doc.sliceString(first.from, line.to),
  );
  if (!marker) return;
  return {
    from: root.from,
    to: root.to,
    type: marker[1] as CalloutType,
    marker: { from: first.from, to: first.from + marker[0].trimEnd().length },
  };
}

class CalloutValue extends RangeValue {
  constructor(readonly type: CalloutType) {
    super();
  }
  override eq(other: RangeValue): boolean {
    return other instanceof CalloutValue && this.type === other.type;
  }
}
export interface CalloutIndex {
  contexts: RangeSet<CalloutValue>;
  changedRanges: readonly SourceRange[];
}
export function changedCalloutContexts(
  before: CalloutIndex['contexts'],
  after: CalloutIndex['contexts'],
  length: number,
): SourceRange[] {
  const ranges: SourceRange[] = [];
  const changed = (from: number, to: number): void => {
    if (from < to) ranges.push({ from, to });
  };
  // Compare non-point semantic extents, including removed or split containers.
  RangeSet.compare([before], [after], ChangeSet.empty(length), {
    compareRange: changed,
    comparePoint: changed,
  });
  return ranges;
}
function collect(
  doc: Text,
  tree: Tree,
  ranges: readonly SourceRange[],
  parsedTo: number,
  completeFixedTrees = false,
): Range<CalloutValue>[] {
  const result: Range<CalloutValue>[] = [],
    seen = new Set<number>();
  for (const range of semanticTargetsMayExist(tree, 'callouts', ranges, completeFixedTrees)
    ? ranges
    : [])
    tree.iterate({
      from: range.from,
      to: range.to,
      enter(ref) {
        if (ref.name === 'Document') return;
        if (ref.name === 'Blockquote') {
          const context = calloutContext(doc, ref.node, parsedTo);
          if (context && !seen.has(context.from)) {
            seen.add(context.from);
            result.push(new CalloutValue(context.type).range(context.from, context.to));
          }
        }
        return false;
      },
    });
  return result;
}
export function buildCalloutIndex(doc: Text, tree: Tree, parsedTo = doc.length): CalloutIndex {
  return {
    contexts: RangeSet.of(collect(doc, tree, [{ from: 0, to: parsedTo }], parsedTo), true),
    changedRanges: [],
  };
}
/** Only a changed type or container boundary refreshes other editing paragraphs. */
export function updateCalloutIndex(
  previous: CalloutIndex,
  oldDoc: Text,
  oldTree: Tree,
  doc: Text,
  tree: Tree,
  changes: ChangeDesc,
  parsedTo: number,
  completeFixedTrees = false,
): CalloutIndex {
  const ranges = changedSemanticRanges(oldDoc, oldTree, doc, tree, changes, completeFixedTrees),
    mapped = previous.contexts.map(changes);
  const contexts = removeSemanticRanges(mapped, ranges, parsedTo).update({
    add: collect(doc, tree, ranges, parsedTo, completeFixedTrees),
    sort: true,
  });
  return { contexts, changedRanges: changedCalloutContexts(mapped, contexts, doc.length) };
}
