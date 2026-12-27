import {
  countColumn,
  RangeSet,
  RangeValue,
  type ChangeDesc,
  type Range,
  type Text,
} from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';
import { changedSemanticRanges, removeSemanticRanges } from './semantic-ranges';
import { semanticTargetsMayExist } from './semantic-targets';
import type { SourceRange } from './inline-types';

export interface DiagramSource extends SourceRange {
  code: string;
  bodyFrom: number;
  bodyTo: number;
}
export interface DiagramExpression extends DiagramSource {
  identity: number;
}
/** Use actual CodeText spans: quotes, list indentation and fence padding stay source only. */
export function diagramSource(doc: Text, node: SyntaxNode): DiagramSource | undefined {
  if (node.name !== 'FencedCode') return;
  const info = node.getChild('CodeInfo'),
    marks = node.getChildren('CodeMark');
  if (
    !info ||
    doc.sliceString(info.from, info.to).trim().split(/\s+/)[0]?.toLowerCase() !== 'mermaid' ||
    marks.length !== 2
  )
    return;
  const opening = marks[0]!,
    closing = marks[1]!;
  const openLine = doc.lineAt(opening.from),
    closeLine = doc.lineAt(closing.from);
  if (closeLine.number <= openLine.number) return;
  const text = node.getChildren('CodeText'),
    lines: Array<{ text: string; column: number }> = [];
  let cursor = 0;
  for (let number = openLine.number + 1; number < closeLine.number; number++) {
    const line = doc.line(number);
    while (cursor < text.length && text[cursor]!.to < line.from) cursor++;
    const parts: string[] = [];
    let column = 0;
    for (let index = cursor; index < text.length && text[index]!.from <= line.to; index++) {
      const from = Math.max(line.from, text[index]!.from),
        to = Math.min(line.to, text[index]!.to);
      if (from < to) {
        if (!parts.length) column = countColumn(doc.sliceString(line.from, from), 4);
        parts.push(doc.sliceString(from, to));
      }
    }
    lines.push({ text: parts.join('').replace(/\r$/, ''), column });
  }
  const openingPrefix = doc
    .sliceString(openLine.from, opening.from)
    .replace(/\[\^[^\s\]]+\]:[ \t]*/g, '    ');
  const first = lines.find((line) => line.text.length),
    indent = Math.max(0, Math.min(3, countColumn(openingPrefix, 4) - (first?.column ?? 0)));
  const code = lines
    .map((line) => {
      let position = 0,
        column = line.column;
      const target = column + indent;
      while (position < line.text.length && column < target && /[ \t]/.test(line.text[position]!)) {
        column += line.text[position] === '\t' ? 4 - (column % 4) : 1;
        position++;
      }
      return ' '.repeat(Math.max(0, column - target)) + line.text.slice(position);
    })
    .join('\n');
  if (!code.trim()) return;
  return {
    from: node.from,
    to: node.to,
    bodyFrom: Math.min(doc.length, openLine.to + 1),
    bodyTo: closeLine.from,
    code,
  };
}
class DiagramValue extends RangeValue {
  override startSide = 1;
  override endSide = -1;
  constructor(
    readonly code: string,
    readonly bodyFrom: number,
    readonly bodyTo: number,
    readonly identity: number,
  ) {
    super();
  }
  absolute(from: number, to: number): DiagramExpression {
    return {
      from,
      to,
      code: this.code,
      bodyFrom: from + this.bodyFrom,
      bodyTo: from + this.bodyTo,
      identity: this.identity,
    };
  }
}
export class DiagramIndex {
  constructor(
    readonly ranges: RangeSet<DiagramValue>,
    readonly nextIdentity: number,
    readonly scannedRanges: readonly SourceRange[],
  ) {}
  expressionAt(position: number): DiagramExpression | undefined {
    let result: DiagramExpression | undefined;
    this.ranges.between(position, position, (from, to, value) => {
      if (from <= position && to >= position) result = value.absolute(from, to);
    });
    return result;
  }
  expressions(): DiagramExpression[] {
    const result: DiagramExpression[] = [];
    for (const cursor = this.ranges.iter(); cursor.value; cursor.next())
      result.push(cursor.value.absolute(cursor.from, cursor.to));
    return result;
  }
}
const opaque = new Set(['Frontmatter', 'HTMLBlock', 'CommentBlock', 'CodeBlock', 'BlockMath']);
function collect(
  doc: Text,
  tree: Tree,
  ranges: readonly SourceRange[],
  parsedTo: number,
  previous: RangeSet<DiagramValue>,
  firstIdentity: number,
  completeFixedTrees = false,
) {
  const result: Range<DiagramValue>[] = [],
    seen = new Set<number>();
  let nextIdentity = firstIdentity;
  for (const range of semanticTargetsMayExist(tree, 'diagrams', ranges, completeFixedTrees)
    ? ranges
    : [])
    tree.iterate({
      from: range.from,
      to: range.to,
      enter(ref) {
        if (opaque.has(ref.name)) return false;
        if (completeFixedTrees && ref.name === 'Paragraph') return false;
        if (ref.name !== 'FencedCode') return;
        if (
          seen.has(ref.from) ||
          ref.to > parsedTo ||
          (ref.to >= parsedTo && parsedTo < doc.length)
        )
          return false;
        seen.add(ref.from);
        const source = diagramSource(doc, ref.node);
        if (!source) return false;
        let reused: DiagramValue | undefined;
        previous.between(ref.from, ref.to, (from, to, value) => {
          if (
            from === ref.from &&
            to === ref.to &&
            value.code === source.code &&
            value.bodyFrom === source.bodyFrom - from &&
            value.bodyTo === source.bodyTo - from
          )
            reused = value;
        });
        result.push(
          (
            reused ??
            new DiagramValue(
              source.code,
              source.bodyFrom - source.from,
              source.bodyTo - source.from,
              nextIdentity++,
            )
          ).range(ref.from, ref.to),
        );
        return false;
      },
    });
  return { ranges: result, nextIdentity };
}
export function buildDiagramIndex(
  doc: Text,
  tree: Tree,
  parsedTo = doc.length,
  previous?: DiagramIndex,
): DiagramIndex {
  const ranges = [{ from: 0, to: Math.min(parsedTo, tree.length) }],
    found = collect(
      doc,
      tree,
      ranges,
      ranges[0]!.to,
      previous?.ranges ?? RangeSet.empty,
      previous?.nextIdentity ?? 1,
    );
  return new DiagramIndex(RangeSet.of(found.ranges, true), found.nextIdentity, ranges);
}
export function updateDiagramIndex(
  previous: DiagramIndex,
  oldDoc: Text,
  oldTree: Tree,
  doc: Text,
  tree: Tree,
  changes: ChangeDesc,
  parsedTo: number,
  completeFixedTrees = false,
): DiagramIndex {
  const ranges = changedSemanticRanges(oldDoc, oldTree, doc, tree, changes, completeFixedTrees),
    mapped = previous.ranges.map(changes),
    found = collect(
      doc,
      tree,
      ranges,
      Math.min(parsedTo, tree.length),
      mapped,
      previous.nextIdentity,
      completeFixedTrees,
    );
  return new DiagramIndex(
    removeSemanticRanges(mapped, ranges, parsedTo).update({ add: found.ranges, sort: true }),
    found.nextIdentity,
    ranges,
  );
}
