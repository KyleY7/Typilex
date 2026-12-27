import { TreeFragment, type Input, type PartialParse, type Tree } from '@lezer/common';
import { BlockContext, type MarkdownConfig, type MarkdownParser } from '@lezer/markdown';

interface ReadDependency {
  owner: number;
  to: number;
  throughEnd: boolean;
}
interface Dependency {
  ownerFrom: number;
  ownerTo: number;
  readTo: number;
  throughEnd: boolean;
}
interface ParseSession {
  reads: ReadDependency[];
  inputLength: number;
}
interface TreeDependencies {
  ranges: readonly Dependency[];
  inputLength: number;
}
const sessions = new WeakMap<Input, ParseSession>();
const contexts = new WeakMap<BlockContext, ParseSession>();
const dependencies = new WeakMap<Tree, TreeDependencies>();
/** Internal read-only diagnostics, never exposed through the editor or IPC. */
export function blockLookaheadSnapshot(tree: Tree): readonly Dependency[] {
  return dependencies.get(tree)?.ranges ?? [];
}

/** Register before lookahead consumers; never inspect the context's private input. */
export const trackBlockLookahead: MarkdownConfig = {
  wrap(inner, input) {
    const session = sessions.get(input);
    if (inner instanceof BlockContext && session) contexts.set(inner, session);
    return inner;
  },
};
export function recordBlockLookahead(
  cx: BlockContext,
  owner: number,
  to: number,
  throughEnd = false,
): void {
  contexts.get(cx)?.reads.push({ owner, to, throughEnd });
}

function storeDependencies(tree: Tree, session: ParseSession): void {
  const ranges = new Map<string, Dependency>();
  for (const read of session.reads) {
    if (read.owner >= tree.length) continue;
    let owner = tree.topNode.resolveInner(Math.min(read.owner, tree.length), 1);
    while (owner.parent && !owner.type.is('Block')) owner = owner.parent;
    if (owner.name === 'Document' || (read.to <= owner.to && !read.throughEnd)) continue;
    const key = `${owner.from}:${owner.to}`,
      previous = ranges.get(key);
    ranges.set(key, {
      ownerFrom: owner.from,
      ownerTo: owner.to,
      readTo: Math.max(read.to, previous?.readTo ?? 0),
      throughEnd: read.throughEnd || previous?.throughEnd === true,
    });
  }
  dependencies.set(tree, { ranges: [...ranges.values()], inputLength: session.inputLength });
}

/** Reused blocks must carry their negative/forward proofs into the next tree. */
function inheritedReads(fragments: readonly TreeFragment[], inputLength: number): ReadDependency[] {
  const result: ReadDependency[] = [],
    seen = new Set<string>();
  for (const fragment of fragments)
    for (const dependency of dependencies.get(fragment.tree)?.ranges ?? []) {
      if (
        dependency.ownerFrom < fragment.from + fragment.offset ||
        dependency.ownerTo > fragment.to + fragment.offset ||
        !retained(dependency, fragment.tree, fragment.offset, fragments, inputLength)
      )
        continue;
      const owner = dependency.ownerFrom - fragment.offset,
        to = dependency.readTo - fragment.offset,
        key = `${owner}:${to}:${dependency.throughEnd}`;
      if (!seen.has(key)) {
        seen.add(key);
        result.push({ owner, to, throughEnd: dependency.throughEnd });
      }
    }
  return result;
}

/** A dependency must remain in one unchanged fragment, including its boundary. */
function retained(
  dependency: Dependency,
  tree: Tree,
  offset: number,
  fragments: readonly TreeFragment[],
  inputLength: number,
): boolean {
  return fragments.some(
    (fragment) =>
      fragment.tree === tree &&
      fragment.offset === offset &&
      fragment.from + offset <= dependency.ownerFrom &&
      fragment.to + offset >= dependency.readTo &&
      !(fragment.openStart && fragment.from + offset === dependency.ownerFrom) &&
      !(fragment.openEnd && fragment.to + offset === dependency.readTo) &&
      (!dependency.throughEnd || (fragment.to === inputLength && !fragment.openEnd)),
  );
}
function validFragments(input: Input, fragments: readonly TreeFragment[]): readonly TreeFragment[] {
  const result: TreeFragment[] = [];
  for (const fragment of fragments) {
    const metadata = dependencies.get(fragment.tree);
    if (!metadata?.ranges.length) {
      result.push(fragment);
      continue;
    }
    const holes = metadata.ranges
      .filter(
        (dependency) =>
          !retained(dependency, fragment.tree, fragment.offset, fragments, input.length),
      )
      .map((dependency) => ({
        from: Math.max(fragment.from, dependency.ownerFrom - fragment.offset),
        to: Math.min(fragment.to, dependency.ownerTo - fragment.offset),
      }))
      .filter((range) => range.from < range.to)
      .sort((a, b) => a.from - b.from || a.to - b.to);
    let from = fragment.from,
      openStart = fragment.openStart;
    for (const hole of holes) {
      if (hole.to <= from) continue;
      if (hole.from > from)
        result.push(
          new TreeFragment(from, hole.from, fragment.tree, fragment.offset, openStart, true),
        );
      from = Math.max(from, hole.to);
      openStart = true;
    }
    if (from < fragment.to)
      result.push(
        from === fragment.from
          ? fragment
          : new TreeFragment(
              from,
              fragment.to,
              fragment.tree,
              fragment.offset,
              openStart,
              fragment.openEnd,
            ),
      );
  }
  return result;
}

/** Public createParse adapter, inside the existing bounded complete-result cache. */
export function preserveBlockLookahead(parser: MarkdownParser): void {
  const original = parser.createParse;
  parser.createParse = function (input, fragments, ranges): PartialParse {
    const fragmentsToUse = validFragments(input, fragments);
    const previous = sessions.get(input),
      session: ParseSession = {
        reads: inheritedReads(fragmentsToUse, input.length),
        inputLength: input.length,
      };
    sessions.set(input, session);
    let inner: PartialParse;
    try {
      inner = original.call(this, input, fragmentsToUse, ranges);
    } finally {
      if (previous) sessions.set(input, previous);
      else sessions.delete(input);
    }
    return {
      get parsedPos() {
        return inner.parsedPos;
      },
      get stoppedAt() {
        return inner.stoppedAt;
      },
      stopAt(position) {
        inner.stopAt(position);
      },
      advance() {
        const tree = inner.advance();
        if (tree) storeDependencies(tree, session);
        return tree;
      },
    };
  };
}
