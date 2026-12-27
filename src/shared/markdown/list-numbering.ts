import { ChangeSet, RangeSet, RangeValue, type Range, type Text } from '@codemirror/state';
import { IterMode, type Tree } from '@lezer/common';
import type { SourceRange } from './inline-types';
class ListNumber extends RangeValue {
  constructor(readonly label: string) {
    super();
  }
  override eq(other: RangeValue) {
    return other instanceof ListNumber && this.label === other.label;
  }
}
export type ListNumberIndex = RangeSet<ListNumber>;
const opaque = new Set([
  'Paragraph',
  'Task',
  'Table',
  'FencedCode',
  'CodeBlock',
  'HTMLBlock',
  'Frontmatter',
  'BlockMath',
  'LinkReference',
]);
/** GFM uses the first source number and sibling order, including nested lists. */
export function buildListNumberIndex(
  doc: Text,
  tree: Tree,
  parsedTo = doc.length,
): ListNumberIndex {
  const entries: Range<ListNumber>[] = [];
  tree.iterate({
    from: 0,
    to: parsedTo,
    mode: IterMode.IgnoreMounts,
    enter(ref) {
      if (opaque.has(ref.name)) return false;
      if (ref.name !== 'OrderedList') return;
      let number: number | undefined;
      for (let item = ref.node.firstChild; item; item = item.nextSibling) {
        if (item.name !== 'ListItem') continue;
        const mark = item.getChild('ListMark');
        if (!mark || mark.to > parsedTo) continue;
        const raw = doc.sliceString(mark.from, mark.to);
        if (!/^\d{1,9}[.)]$/.test(raw)) continue;
        number = number === undefined ? Number.parseInt(raw, 10) : number + 1;
        entries.push(new ListNumber(String(number) + raw.at(-1)!).range(mark.from, mark.to));
      }
    },
  });
  return RangeSet.of(entries, true);
}
export function listNumberAt(index: ListNumberIndex, position: number): string | undefined {
  let label: string | undefined;
  index.between(position, position, (from, _to, value) => {
    if (from === position) label = value.label;
  });
  return label;
}
export function changedListNumbers(
  before: ListNumberIndex,
  after: ListNumberIndex,
  length: number,
): SourceRange[] {
  const ranges: SourceRange[] = [],
    changed = (from: number, to: number) => {
      if (from < to) ranges.push({ from, to });
    };
  RangeSet.compare([before], [after], ChangeSet.empty(length), {
    compareRange: changed,
    comparePoint: changed,
  });
  return ranges;
}
