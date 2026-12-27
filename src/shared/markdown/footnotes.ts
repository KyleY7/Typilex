import { RangeSet, RangeValue, type ChangeDesc, type Range, type Text } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';
import type { SourceRange } from './inline-types';
import { normalizeReferenceLabel } from './references';
import { changedSemanticRanges, removeSemanticRanges } from './semantic-ranges';
import { semanticTargetsMayExist } from './semantic-targets';

export interface FootnoteDefinition extends SourceRange {
  label: string;
  sourceLabel: string;
  headerTo: number;
  hasContent: boolean;
}
export interface FootnoteUse extends SourceRange {
  label: string;
  sourceLabel: string;
  ownerFrom?: number;
}
export interface FootnoteNote {
  readonly definition: FootnoteDefinition;
  readonly number: number;
  readonly references: readonly FootnoteUse[];
}

class DefinitionValue extends RangeValue {
  constructor(
    readonly label: string,
    readonly sourceLabel: string,
    readonly headerTo: number,
    readonly hasContent: boolean,
  ) {
    super();
  }
  absolute(from: number, to: number): FootnoteDefinition {
    return {
      from,
      to,
      label: this.label,
      sourceLabel: this.sourceLabel,
      headerTo: from + this.headerTo,
      hasContent: this.hasContent,
    };
  }
}
class UseValue extends RangeValue {
  constructor(
    readonly label: string,
    readonly sourceLabel: string,
    readonly ownerOffset?: number,
  ) {
    super();
  }
  absolute(from: number, to: number): FootnoteUse {
    return {
      from,
      to,
      label: this.label,
      sourceLabel: this.sourceLabel,
      ...(this.ownerOffset === undefined ? {} : { ownerFrom: from + this.ownerOffset }),
    };
  }
}

function definitionSource(doc: Text, node: SyntaxNode): FootnoteDefinition | undefined {
  const mark = node.getChild('FootnoteDefinitionMark'),
    label = mark?.getChild('FootnoteLabel');
  if (!mark || !label) return;
  const sourceLabel = doc.sliceString(label.from, label.to);
  let hasContent = false;
  for (let child = node.firstChild; child; child = child.nextSibling)
    if (
      !['FootnoteDefinitionMark', 'FootnoteIndent', 'QuoteMark'].includes(child.name) &&
      child.to > child.from
    )
      hasContent = true;
  return {
    from: node.from,
    to: node.to,
    label: normalizeReferenceLabel(sourceLabel),
    sourceLabel,
    headerTo: mark.to,
    hasContent,
  };
}

const opaque = new Set([
  'FencedCode',
  'CodeBlock',
  'InlineCode',
  'HTMLBlock',
  'CommentBlock',
  'Comment',
  'Image',
]);
function collect(
  doc: Text,
  tree: Tree,
  ranges: readonly SourceRange[],
  parsedTo: number,
  completeFixedTrees = false,
) {
  const definitions: Range<DefinitionValue>[] = [],
    uses: Range<UseValue>[] = [],
    seen = new Set<string>();
  for (const range of semanticTargetsMayExist(tree, 'footnotes', ranges, completeFixedTrees)
    ? ranges
    : [])
    tree.iterate({
      from: range.from,
      to: range.to,
      enter(reference) {
        if (reference.name === 'Document') return;
        if (reference.to > parsedTo || opaque.has(reference.name)) return false;
        if (reference.name === 'FootnoteDefinition') {
          const definition = definitionSource(doc, reference.node),
            key = `d:${reference.from}:${reference.to}`;
          if (definition && !seen.has(key)) {
            seen.add(key);
            definitions.push(
              new DefinitionValue(
                definition.label,
                definition.sourceLabel,
                definition.headerTo - definition.from,
                definition.hasContent,
              ).range(definition.from, definition.to),
            );
          }
        } else if (reference.name === 'FootnoteReference') {
          const label = reference.node.getChild('FootnoteLabel'),
            key = `u:${reference.from}:${reference.to}`;
          if (label && !seen.has(key)) {
            seen.add(key);
            const sourceLabel = doc.sliceString(label.from, label.to);
            let owner = reference.node.parent;
            while (owner && owner.name !== 'FootnoteDefinition') owner = owner.parent;
            uses.push(
              new UseValue(
                normalizeReferenceLabel(sourceLabel),
                sourceLabel,
                owner ? owner.from - reference.from : undefined,
              ).range(reference.from, reference.to),
            );
          }
          return false;
        }
      },
    });
  return { definitions, uses };
}

interface Lookup {
  readonly definitions: ReadonlyMap<string, FootnoteDefinition>;
  readonly identities: ReadonlyMap<string, DefinitionValue>;
}
interface Graph {
  readonly notes: ReadonlyMap<string, FootnoteNote>;
  readonly references: ReadonlyMap<number, { note: FootnoteNote; use: FootnoteUse }>;
}

/** Number by main-text occurrence, then reachable note content; cycles never recurse. */
export class FootnoteIndex {
  private cachedLookup: Lookup | undefined;
  private cachedGraph: Graph | undefined;
  constructor(
    readonly definitions: RangeSet<DefinitionValue>,
    readonly uses: RangeSet<UseValue>,
    readonly scannedRanges: readonly SourceRange[],
  ) {}
  private get lookup(): Lookup {
    if (this.cachedLookup) return this.cachedLookup;
    const definitions = new Map<string, FootnoteDefinition>(),
      identities = new Map<string, DefinitionValue>();
    for (const cursor = this.definitions.iter(); cursor.value; cursor.next()) {
      if (cursor.value.hasContent && !definitions.has(cursor.value.label)) {
        definitions.set(cursor.value.label, cursor.value.absolute(cursor.from, cursor.to));
        identities.set(cursor.value.label, cursor.value);
      }
    }
    return (this.cachedLookup = { definitions, identities });
  }
  get labels(): IterableIterator<string> {
    return this.lookup.definitions.keys();
  }
  definition(label: string): FootnoteDefinition | undefined {
    return this.lookup.definitions.get(label);
  }
  definitionAt(position: number): FootnoteDefinition | undefined {
    let definition: FootnoteDefinition | undefined;
    this.definitions.between(position, position, (from, to, value) => {
      if (from === position) definition = value.absolute(from, to);
    });
    return definition;
  }
  private get graph(): Graph {
    if (this.cachedGraph) return this.cachedGraph;
    const notes = new Map<
      string,
      { definition: FootnoteDefinition; number: number; references: FootnoteUse[] }
    >();
    const references = new Map<number, { note: FootnoteNote; use: FootnoteUse }>();
    const owned = new Map<number, FootnoteUse[]>(),
      body: FootnoteUse[] = [];
    for (const cursor = this.uses.iter(); cursor.value; cursor.next()) {
      const use = cursor.value.absolute(cursor.from, cursor.to);
      if (use.ownerFrom === undefined) body.push(use);
      else {
        const entries = owned.get(use.ownerFrom) ?? [];
        entries.push(use);
        owned.set(use.ownerFrom, entries);
      }
    }
    const queue: string[] = [];
    const add = (use: FootnoteUse): void => {
      const definition = this.definition(use.label);
      if (!definition) return;
      let note = notes.get(use.label);
      if (!note) {
        note = { definition, number: notes.size + 1, references: [] };
        notes.set(use.label, note);
        queue.push(use.label);
      }
      note.references.push(use);
      references.set(use.from, { note, use });
    };
    for (const use of body) add(use);
    for (let index = 0; index < queue.length; index++)
      for (const use of owned.get(notes.get(queue[index]!)!.definition.from) ?? []) add(use);
    return (this.cachedGraph = { notes, references });
  }
  note(label: string): FootnoteNote | undefined {
    return this.graph.notes.get(label);
  }
  useAt(position: number): FootnoteUse | undefined {
    let result: FootnoteUse | undefined;
    this.uses.between(position, position, (from, to, value) => {
      if (from <= position && to >= position) result = value.absolute(from, to);
    });
    return result;
  }
  referenceAt(position: number): { note: FootnoteNote; use: FootnoteUse } | undefined {
    const use = this.useAt(position);
    return use ? this.graph.references.get(use.from) : undefined;
  }
  presentationIdentity(label: string): {
    definition: object | undefined;
    number: number | undefined;
    count: number;
  } {
    const note = this.note(label);
    return {
      definition: this.lookup.identities.get(label),
      number: note?.number,
      count: note?.references.length ?? 0,
    };
  }
  dependents(labels: ReadonlySet<string>): SourceRange[] {
    const ranges: SourceRange[] = [];
    if (!labels.size) return ranges;
    for (const set of [this.definitions, this.uses])
      for (const cursor = set.iter(); cursor.value; cursor.next())
        if (labels.has(cursor.value.label)) ranges.push({ from: cursor.from, to: cursor.to });
    return ranges;
  }
}

export function buildFootnoteIndex(doc: Text, tree: Tree, parsedTo = doc.length): FootnoteIndex {
  const ranges = [{ from: 0, to: doc.length }],
    entries = collect(doc, tree, ranges, Math.min(tree.length, parsedTo));
  return new FootnoteIndex(
    RangeSet.of(entries.definitions, true),
    RangeSet.of(entries.uses, true),
    ranges,
  );
}

export function updateFootnoteIndex(
  previous: FootnoteIndex,
  oldDoc: Text,
  oldTree: Tree,
  doc: Text,
  tree: Tree,
  changes: ChangeDesc,
  parsedTo: number,
  completeFixedTrees = false,
): FootnoteIndex {
  const ranges = changedSemanticRanges(oldDoc, oldTree, doc, tree, changes, completeFixedTrees),
    entries = collect(doc, tree, ranges, Math.min(tree.length, parsedTo), completeFixedTrees);
  return new FootnoteIndex(
    removeSemanticRanges(previous.definitions.map(changes), ranges, parsedTo).update({
      add: entries.definitions,
      sort: true,
    }),
    removeSemanticRanges(previous.uses.map(changes), ranges, parsedTo).update({
      add: entries.uses,
      sort: true,
    }),
    ranges,
  );
}

export function changedFootnoteLabels(
  before: FootnoteIndex,
  after: FootnoteIndex,
): ReadonlySet<string> {
  const labels = new Set([...before.labels, ...after.labels]),
    changed = new Set<string>();
  for (const label of labels) {
    const previous = before.presentationIdentity(label),
      next = after.presentationIdentity(label);
    if (
      previous.definition !== next.definition ||
      previous.number !== next.number ||
      previous.count !== next.count
    )
      changed.add(label);
  }
  return changed;
}
