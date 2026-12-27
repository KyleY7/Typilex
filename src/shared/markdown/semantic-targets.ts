import { IterMode, type Tree } from '@lezer/common';
import type { SourceRange } from './inline-types';
export type SemanticTarget =
  'references' | 'footnotes' | 'outline' | 'math' | 'diagrams' | 'callouts';
const bits: Readonly<Record<SemanticTarget, number>> = {
  references: 1,
  footnotes: 2,
  outline: 4,
  math: 8,
  diagrams: 16,
  callouts: 32,
};
const all = 63,
  maxNodes = 65_536,
  maxTextUnits = 1_048_576;
// Structural facts only: a Tree can be shared by different text, so no extracted value is cached.
const recent: Array<{ tree: Tree; mask: number }> = [];
function mask(tree: Tree): number {
  const found = recent.findIndex((entry) => entry.tree === tree);
  if (found >= 0) {
    const [entry] = recent.splice(found, 1);
    recent.push(entry!);
    return entry!.mask;
  }
  const cursor = tree.cursor(IterMode.IgnoreMounts);
  let result = 0,
    count = 0;
  do {
    const name = cursor.name;
    if (name === 'Link' || name === 'Image' || name === 'LinkReference') result |= bits.references;
    else if (name === 'FootnoteDefinition' || name === 'FootnoteReference')
      result |= bits.footnotes;
    else if (/^(?:ATX|Setext)Heading[1-6]$/.test(name) || name === 'TableOfContents')
      result |= bits.outline;
    else if (name === 'InlineMath' || name === 'BlockMath') result |= bits.math;
    else if (name === 'FencedCode') result |= bits.diagrams;
    else if (name === 'Blockquote') result |= bits.callouts;
    if (result === all) break;
    if (++count >= maxNodes) {
      result = all;
      break;
    }
  } while (cursor.next());
  recent.push({ tree, mask: result });
  let retained = recent.reduce((sum, entry) => sum + entry.tree.length, 0);
  while (recent.length > 2 || retained > maxTextUnits) {
    retained -= recent.shift()!.tree.length;
  }
  return result;
}
/** Absence is a proof only for complete fixed outer trees; small queries use their ordinary walk. */
export function semanticTargetsMayExist(
  tree: Tree,
  target: SemanticTarget,
  ranges: readonly SourceRange[],
  completeFixedTrees: boolean,
): boolean {
  if (
    !completeFixedTrees ||
    tree.length > maxTextUnits ||
    !ranges.some((range) => range.to - range.from >= 4096)
  )
    return true;
  return (mask(tree) & bits[target]) !== 0;
}
