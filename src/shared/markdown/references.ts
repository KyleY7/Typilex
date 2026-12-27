import { RangeSet, RangeValue, type ChangeDesc, type Range, type Text } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';
import { decodeHTMLStrict } from 'entities';
import folding from './unicode-case-folding.json';
import type { SourceRange } from './inline-types';
import { changedSemanticRanges, removeSemanticRanges } from './semantic-ranges';
import { semanticTargetsMayExist } from './semantic-targets';

/** Unicode 17 default full case folding, without locale or normalization changes. */
export function normalizeReferenceLabel(label: string): string {
  const compact = label.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '').replace(/[ \t\r\n]+/g, ' ');
  let result = '';
  const table: Readonly<Record<string, string>> = folding;
  for (const character of compact) result += table[character.codePointAt(0)!] ?? character;
  return result;
}

/** Decode each source escape/entity once; an escaped ampersand stays literal. */
export function decodeLinkText(value: string): string {
  return value.replace(
    /\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])|&(?:#[xX][0-9A-Fa-f]+|#[0-9]+|[A-Za-z][A-Za-z0-9]+);/g,
    (match: string, escaped: string | undefined) => escaped ?? decodeHTMLStrict(match),
  );
}

export interface ReferenceDefinition extends SourceRange {
  label: string;
  href: string;
  title?: string;
}
export interface ReferenceUse extends SourceRange {
  label: string;
  textFrom: number;
  textTo: number;
  form: 'full' | 'collapsed' | 'shortcut';
}

/** Composite markup is not part of a label, URL or title's logical text. */
export function logicalReferenceText(
  doc: Text,
  node: SyntaxNode,
  range: SourceRange = node,
): string {
  const prefixes = new Map<number, number>();
  const visit = (parent: SyntaxNode): void => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.to <= range.from || child.from >= range.to) continue;
      if (child.name === 'QuoteMark' || child.name === 'FootnoteIndent') {
        const from = Math.max(range.from, doc.lineAt(child.from).from);
        const to = Math.min(
          range.to,
          child.to +
            (child.name === 'QuoteMark' && /^[ \t]$/.test(doc.sliceString(child.to, child.to + 1))
              ? 1
              : 0),
        );
        prefixes.set(from, Math.max(prefixes.get(from) ?? from, to));
      } else visit(child);
    }
  };
  visit(node);
  let result = '',
    from = range.from;
  for (const [start, to] of [...prefixes].sort((a, b) => a[0] - b[0])) {
    result += doc.sliceString(from, start);
    from = to;
  }
  result += doc.sliceString(from, range.to);
  // Continuation indentation belongs to the definition block, not its field.
  return node.parent?.name === 'LinkReference' ? result.replace(/\n[ \t]*/g, '\n') : result;
}

/** Lezer reports candidate references even when their definition is missing. */
export function referenceUse(doc: Text, node: SyntaxNode): ReferenceUse | undefined {
  if (node.name === 'LinkLabel') {
    const label = normalizeReferenceLabel(logicalReferenceText(doc, node).slice(1, -1));
    if (label)
      return {
        from: node.from,
        to: node.to,
        label,
        textFrom: node.from + 1,
        textTo: node.to - 1,
        form: 'shortcut',
      };
    return;
  }
  if (node.name !== 'Link' && node.name !== 'Image') return;
  const marks: SyntaxNode[] = [];
  let labelNode: SyntaxNode | undefined;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === 'LinkMark') marks.push(child);
    else if (child.name === 'LinkLabel') labelNode = child;
    else if (child.name === 'URL') return;
  }
  if (marks.length !== 2) return;
  const [open, close] = marks;
  if (
    !open ||
    !close ||
    open.to > close.from ||
    doc.sliceString(open.from, open.to) !== (node.name === 'Image' ? '![' : '[')
  )
    return;
  const explicit = labelNode ? logicalReferenceText(doc, labelNode).slice(1, -1) : undefined;
  // Only [] is collapsed. A nonempty whitespace label is invalid, not shorthand.
  const form = explicit === undefined ? 'shortcut' : explicit === '' ? 'collapsed' : 'full';
  const label = normalizeReferenceLabel(
    form === 'full'
      ? explicit!
      : logicalReferenceText(doc, node, { from: open.to, to: close.from }),
  );
  if (!label) return;
  return { from: node.from, to: node.to, label, textFrom: open.to, textTo: close.from, form };
}

/** A valid nested link takes precedence; an unresolved reference does not. */
export function hasLinkedDescendant(doc: Text, node: SyntaxNode, index?: ReferenceIndex): boolean {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === 'Image' || child.name === 'InlineCode' || child.name === 'LinkLabel')
      continue;
    if (child.name === 'Autolink') return true;
    if (child.name === 'Link') {
      const use = referenceUse(doc, child);
      if (use && index?.definition(use.label)) return true;
      if (!use)
        for (let part = child.firstChild; part; part = part.nextSibling)
          if (part.name === 'URL') return true;
    }
    if (hasLinkedDescendant(doc, child, index)) return true;
  }
  return false;
}

function definition(doc: Text, node: SyntaxNode): ReferenceDefinition | undefined {
  let label: string | undefined, href: string | undefined, title: string | undefined;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === 'LinkLabel')
      label = normalizeReferenceLabel(logicalReferenceText(doc, child).slice(1, -1));
    else if (child.name === 'URL') {
      const raw = logicalReferenceText(doc, child);
      href = decodeLinkText(raw.startsWith('<') && raw.endsWith('>') ? raw.slice(1, -1) : raw);
    } else if (child.name === 'LinkTitle')
      title = decodeLinkText(logicalReferenceText(doc, child).slice(1, -1));
  }
  if (!label || href === undefined) return;
  return { from: node.from, to: node.to, label, href, ...(title === undefined ? {} : { title }) };
}

class DefinitionValue extends RangeValue {
  constructor(
    readonly label: string,
    readonly href: string,
    readonly title?: string,
  ) {
    super();
  }
}
class UseValue extends RangeValue {
  constructor(
    readonly label: string,
    readonly textFrom: number,
    readonly textTo: number,
    readonly form: ReferenceUse['form'],
  ) {
    super();
  }
  absolute(from: number, to: number): ReferenceUse {
    return {
      from,
      to,
      label: this.label,
      textFrom: from + this.textFrom,
      textTo: from + this.textTo,
      form: this.form,
    };
  }
}

const opaque = new Set([
  'FencedCode',
  'CodeBlock',
  'InlineCode',
  'HTMLBlock',
  'CommentBlock',
  'Comment',
]);

function collect(
  doc: Text,
  tree: Tree,
  ranges: readonly SourceRange[],
  parsedTo: number,
  completeFixedTrees = false,
) {
  const definitions: Range<DefinitionValue>[] = [],
    uses: Range<UseValue>[] = [];
  const seen = new Set<string>();
  for (const range of semanticTargetsMayExist(tree, 'references', ranges, completeFixedTrees)
    ? ranges
    : [])
    tree.iterate({
      from: range.from,
      to: range.to,
      enter(reference) {
        if (reference.name === 'Document') return;
        if (reference.to > parsedTo || opaque.has(reference.name)) return false;
        if (reference.name === 'LinkReference') {
          const value = definition(doc, reference.node);
          const key = `d:${reference.from}:${reference.to}`;
          if (value && !seen.has(key)) {
            seen.add(key);
            definitions.push(
              new DefinitionValue(value.label, value.href, value.title).range(value.from, value.to),
            );
          }
          return false;
        }
        if (reference.name === 'Link' || reference.name === 'Image') {
          const value = referenceUse(doc, reference.node);
          const key = `u:${reference.from}:${reference.to}`;
          if (value && !seen.has(key)) {
            seen.add(key);
            uses.push(
              new UseValue(
                value.label,
                value.textFrom - value.from,
                value.textTo - value.from,
                value.form,
              ).range(value.from, value.to),
            );
          }
        }
      },
    });
  return { definitions, uses };
}

export class ReferenceIndex {
  private firstDefinitions: ReadonlyMap<string, ReferenceDefinition> | undefined;
  constructor(
    readonly definitions: RangeSet<DefinitionValue>,
    readonly uses: RangeSet<UseValue>,
    readonly scannedRanges: readonly SourceRange[],
  ) {}
  get lookup(): ReadonlyMap<string, ReferenceDefinition> {
    if (this.firstDefinitions) return this.firstDefinitions;
    const result = new Map<string, ReferenceDefinition>();
    for (const cursor = this.definitions.iter(); cursor.value; cursor.next()) {
      const { label, href, title } = cursor.value;
      if (!result.has(label))
        result.set(label, {
          from: cursor.from,
          to: cursor.to,
          label,
          href,
          ...(title === undefined ? {} : { title }),
        });
    }
    return (this.firstDefinitions = result);
  }
  definition(label: string): ReferenceDefinition | undefined {
    return this.lookup.get(label);
  }
  useAt(position: number): ReferenceUse | undefined {
    let result: ReferenceUse | undefined;
    this.uses.between(position, position, (from, to, value) => {
      if (from <= position && to >= position && (!result || to - from < result.to - result.from))
        result = value.absolute(from, to);
    });
    return result;
  }
  dependents(labels: ReadonlySet<string>): SourceRange[] {
    const ranges: SourceRange[] = [];
    if (labels.size)
      for (const cursor = this.uses.iter(); cursor.value; cursor.next())
        if (labels.has(cursor.value.label)) ranges.push({ from: cursor.from, to: cursor.to });
    return ranges;
  }
}

export function buildReferenceIndex(doc: Text, tree: Tree, parsedTo = doc.length): ReferenceIndex {
  const ranges = [{ from: 0, to: doc.length }];
  const entries = collect(doc, tree, ranges, Math.min(tree.length, parsedTo));
  return new ReferenceIndex(
    RangeSet.of(entries.definitions, true),
    RangeSet.of(entries.uses, true),
    ranges,
  );
}

export function changedReferenceLabels(
  before: ReferenceIndex,
  after: ReferenceIndex,
): ReadonlySet<string> {
  const changed = new Set<string>();
  for (const label of new Set([...before.lookup.keys(), ...after.lookup.keys()])) {
    const previous = before.definition(label),
      next = after.definition(label);
    if (!previous || !next || previous.href !== next.href || previous.title !== next.title)
      changed.add(label);
  }
  return changed;
}

export function updateReferenceIndex(
  previous: ReferenceIndex,
  oldDoc: Text,
  oldTree: Tree,
  doc: Text,
  tree: Tree,
  changes: ChangeDesc,
  parsedTo: number,
  completeFixedTrees = false,
): ReferenceIndex {
  const ranges = changedSemanticRanges(oldDoc, oldTree, doc, tree, changes, completeFixedTrees);
  const entries = collect(doc, tree, ranges, Math.min(tree.length, parsedTo), completeFixedTrees);
  return new ReferenceIndex(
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
