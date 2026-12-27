import type { OutlineHeading } from './markdown/document-outline';

export interface OutlineRow extends OutlineHeading {
  depth: number;
  parentAnchor: string | null;
  hasChildren: boolean;
}

export function outlineRows(
  headings: readonly OutlineHeading[],
  collapsed: ReadonlySet<string>,
  flat: boolean,
): OutlineRow[] {
  const parents: Array<{ heading: OutlineHeading; hidden: boolean }> = [];
  const rows: OutlineRow[] = [];
  headings.forEach((heading, index) => {
    while (parents.length && parents.at(-1)!.heading.level >= heading.level) parents.pop();
    const parent = parents.at(-1);
    const hidden = !!parent && (parent.hidden || collapsed.has(parent.heading.anchor));
    if (flat || !hidden)
      rows.push({
        ...heading,
        depth: flat ? 0 : parents.length,
        parentAnchor: flat ? null : (parent?.heading.anchor ?? null),
        hasChildren: !flat && (headings[index + 1]?.level ?? 0) > heading.level,
      });
    parents.push({ heading, hidden });
  });
  return rows;
}

export function activeOutlineAnchor(
  headings: readonly OutlineHeading[],
  position: number,
): string | null {
  return headings[activeOutlineIndex(headings, position)]?.anchor ?? null;
}

export function activeOutlineIndex(headings: readonly OutlineHeading[], position: number): number {
  let low = 0,
    high = headings.length - 1,
    found = -1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (headings[middle].from <= position) {
      found = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  return found;
}
