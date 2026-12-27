import { RangeSet, RangeValue, type ChangeDesc, type Range, type Text } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';
import { logicalReferenceText } from './references';
import { changedSemanticRanges, removeSemanticRanges } from './semantic-ranges';
import { semanticTargetsMayExist } from './semantic-targets';
import type { SourceRange } from './inline-types';

export interface MathSource extends SourceRange {
  tex: string;
  display: boolean;
}
export interface MathExpression extends MathSource {
  identity: number;
}

/** Delimiters and Markdown container prefixes are excluded; TeX stays literal. */
export function mathSource(doc: Text, node: SyntaxNode): MathSource | undefined {
  let tex: string, display: boolean;
  if (node.name === 'InlineMath') {
    display = false;
    tex = logicalReferenceText(doc, node, { from: node.from + 1, to: node.to - 1 });
    for (let parent = node.parent; parent; parent = parent.parent)
      if (parent.name === 'TableCell') {
        // GFM removes one pipe-escaping backslash before inline interpretation.
        tex = tex.replace(/(\\+)\|/g, (raw: string, slashes: string) =>
          slashes.length % 2 ? slashes.slice(1) + '|' : raw,
        );
        break;
      }
  } else if (node.name === 'BlockMath') {
    display = true;
    tex = node
      .getChildren('MathLine')
      .map((line) => doc.sliceString(line.from, line.to).replace(/\r$/, ''))
      .join('\n');
  } else return;
  tex = tex.replace(/\r\n/g, '\n');
  return tex.trim() ? { from: node.from, to: node.to, tex, display } : undefined;
}

class MathValue extends RangeValue {
  override startSide = 1;
  override endSide = -1;
  constructor(
    readonly tex: string,
    readonly display: boolean,
    readonly identity: number,
  ) {
    super();
  }
  absolute(from: number, to: number): MathExpression {
    return { from, to, tex: this.tex, display: this.display, identity: this.identity };
  }
}
export class MathIndex {
  private ordinals?: ReadonlyMap<number, number>;
  constructor(
    readonly ranges: RangeSet<MathValue>,
    readonly nextIdentity: number,
    readonly scannedRanges: readonly SourceRange[],
  ) {}
  expressionAt(position: number): MathExpression | undefined {
    let result: MathExpression | undefined;
    this.ranges.between(position, position, (from, to, value) => {
      if (from <= position && to >= position) result = value.absolute(from, to);
    });
    return result;
  }
  expressions(): MathExpression[] {
    const result: MathExpression[] = [];
    for (const cursor = this.ranges.iter(); cursor.value; cursor.next())
      result.push(cursor.value.absolute(cursor.from, cursor.to));
    return result;
  }
  number(identity: number): number | undefined {
    if (!this.ordinals) {
      const result = new Map<number, number>();
      let ordinal = 0;
      for (const cursor = this.ranges.iter(); cursor.value; cursor.next())
        if (cursor.value.display) result.set(cursor.value.identity, ++ordinal);
      this.ordinals = result;
    }
    return this.ordinals.get(identity);
  }
}
const opaque = new Set([
  'Frontmatter',
  'FencedCode',
  'CodeBlock',
  'HTMLBlock',
  'CommentBlock',
  'Comment',
  'InlineCode',
  'Image',
  'LinkReference',
]);
function collect(
  doc: Text,
  tree: Tree,
  ranges: readonly SourceRange[],
  parsedTo: number,
  previous: RangeSet<MathValue>,
  firstIdentity: number,
  completeFixedTrees = false,
) {
  const result: Range<MathValue>[] = [],
    seen = new Set<string>();
  let nextIdentity = firstIdentity;
  for (const range of semanticTargetsMayExist(tree, 'math', ranges, completeFixedTrees)
    ? ranges
    : [])
    tree.iterate({
      from: range.from,
      to: range.to,
      enter(ref) {
        if (ref.name === 'Document') return;
        if (opaque.has(ref.name)) return false;
        if (ref.name !== 'BlockMath' && ref.name !== 'InlineMath') return;
        if (
          ref.to > parsedTo ||
          (ref.name === 'BlockMath' && ref.to >= parsedTo && parsedTo < doc.length)
        )
          return false;
        const source = mathSource(doc, ref.node),
          key = `${ref.from}:${ref.to}`;
        if (!source || seen.has(key)) return false;
        seen.add(key);
        let reused: MathValue | undefined;
        previous.between(ref.from, ref.to, (from, to, value) => {
          if (
            from === ref.from &&
            to === ref.to &&
            value.tex === source.tex &&
            value.display === source.display
          )
            reused = value;
        });
        result.push(
          (reused ?? new MathValue(source.tex, source.display, nextIdentity++)).range(
            ref.from,
            ref.to,
          ),
        );
        return false;
      },
    });
  return { ranges: result, nextIdentity };
}
export function buildMathIndex(
  doc: Text,
  tree: Tree,
  parsedTo = doc.length,
  previous?: MathIndex,
): MathIndex {
  const ranges = [{ from: 0, to: Math.min(parsedTo, tree.length) }],
    collected = collect(
      doc,
      tree,
      ranges,
      Math.min(parsedTo, tree.length),
      previous?.ranges ?? RangeSet.empty,
      previous?.nextIdentity ?? 1,
    );
  return new MathIndex(RangeSet.of(collected.ranges, true), collected.nextIdentity, ranges);
}
export function updateMathIndex(
  previous: MathIndex,
  oldDoc: Text,
  oldTree: Tree,
  doc: Text,
  tree: Tree,
  changes: ChangeDesc,
  parsedTo: number,
  completeFixedTrees = false,
): MathIndex {
  const ranges = changedSemanticRanges(oldDoc, oldTree, doc, tree, changes, completeFixedTrees),
    mapped = previous.ranges.map(changes),
    collected = collect(
      doc,
      tree,
      ranges,
      Math.min(parsedTo, tree.length),
      mapped,
      previous.nextIdentity,
      completeFixedTrees,
    );
  return new MathIndex(
    removeSemanticRanges(mapped, ranges, parsedTo).update({ add: collected.ranges, sort: true }),
    collected.nextIdentity,
    ranges,
  );
}
