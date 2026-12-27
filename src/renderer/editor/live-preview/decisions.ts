import { inlineStyleOrder as styleOrder } from '../../../shared/markdown/inline-semantics';
import {
  inlineSemanticSpans,
  inlinePresentationUnchanged,
  isCommentBlock,
  projectInline,
} from '../../../shared/markdown/inline-projection';
import type { InlineProjection } from '../../../shared/markdown/inline-types';
import { htmlImage } from '../../../shared/markdown/image-markup';
import { buildReferenceIndex, type ReferenceIndex } from '../../../shared/markdown/references';
import { buildFootnoteIndex, type FootnoteIndex } from '../../../shared/markdown/footnotes';
import { buildDocumentOutline, headingText } from '../../../shared/markdown/document-outline';
import type { SmartPunctuationMode } from '../../../shared/markdown/smart-punctuation';
import type { FormattingOptions } from '../../../shared/markdown/formatting-options';
import { metadataSummary } from '../../../shared/markdown/metadata';
import { calloutContext } from '../../../shared/markdown/callouts';
import { mathSource } from '../../../shared/markdown/math-source';
import { diagramSource } from '../../../shared/markdown/diagram-source';
import {
  buildListNumberIndex,
  listNumberAt,
  type ListNumberIndex,
} from '../../../shared/markdown/list-numbering';
import type { EditorSelection, Text } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';
import { tableSource } from '../tables';
import type {
  BlockWidgetDecision,
  HiddenRange,
  PreviewLine,
  PreviewRun,
  RenderConfig,
  RenderDecisions,
  SourceRange,
  StyleMark,
  InlineTextDecision,
} from './types';

interface EditingUnit extends SourceRange {
  node: SyntaxNode;
  kind?: BlockWidgetDecision['kind'];
  level?: number;
  raw?: boolean;
}

interface StructuralMark extends SourceRange {
  name: string;
  setextUnderline?: boolean;
}

interface NestedBlock extends SourceRange {
  kind: 'heading' | 'hr';
  headingLevel?: number;
}

const protectedNodes = new Set([
  'FencedCode',
  'CodeBlock',
  'Table',
  'Image',
  'HTMLBlock',
  'CommentBlock',
  'HTMLTag',
  'LinkReference',
  'Frontmatter',
  'BlockMath',
]);

function emptyDecisions(): RenderDecisions {
  return { hiddenRanges: [], styleMarks: [], blockWidgets: [], inlineWidgets: [] };
}

function clamp(position: number, length: number): number {
  return Math.max(0, Math.min(length, position));
}

function fullLines(doc: Text, range: SourceRange): SourceRange {
  const from = clamp(range.from, doc.length);
  const to = clamp(range.to, doc.length);
  return {
    from: doc.lineAt(from).from,
    to: doc.lineAt(to > from ? to - 1 : to).to,
  };
}

/** A point owns its logical line; nonempty ranges use half-open intersection. */
function intersects(range: SourceRange, target: SourceRange): boolean {
  return range.from === range.to
    ? range.from >= target.from && range.from <= target.to
    : range.from < target.to && range.to > target.from;
}

function hasAncestor(node: SyntaxNode, name: string): boolean {
  for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
    if (ancestor.name === name) return true;
  }
  return false;
}

function isActive(range: SourceRange, selection: EditorSelection): boolean {
  return selection.ranges.some((selected) => intersects(selected, range));
}

function sortedRanges(ranges: readonly SourceRange[], length: number): SourceRange[] {
  const sorted = ranges
    .map(({ from, to }) => ({ from: clamp(from, length), to: clamp(to, length) }))
    .map(({ from, to }) => ({ from: Math.min(from, to), to: Math.max(from, to) }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const result: SourceRange[] = [];
  for (const range of sorted) {
    const previous = result.at(-1);
    // A point at an interval's exclusive end still owns the following unit.
    // Keep that closed query instead of losing it inside the half-open range.
    if (
      previous &&
      (range.from < previous.to ||
        (range.from === previous.to && (range.to > range.from || previous.from === previous.to)))
    )
      previous.to = Math.max(previous.to, range.to);
    else result.push({ ...range });
  }
  return result;
}

/**
 * Walk only the requested tree intervals. A top-level item owns its nested
 * subtree, while a quote owns each paragraph separately. Keeping the syntax
 * node here lets later passes inspect a local unit without serializing Text.
 */
function editingUnits(
  doc: Text,
  tree: Tree,
  ranges?: readonly SourceRange[],
  calloutsEnabled = true,
): EditingUnit[] {
  const units = new Map<string, EditingUnit>();
  const queries = ranges ? sortedRanges(ranges, doc.length) : [{ from: 0, to: doc.length }];
  for (const query of queries) {
    const nestedTables = (parent: SyntaxNode): void => {
      for (let child = parent.firstChild; child; child = child.nextSibling) {
        if (
          child.name === 'CodeBlock' ||
          (child.name === 'FencedCode' && !diagramSource(doc, child))
        )
          continue;
        if (
          child.name === 'Table' ||
          child.name === 'TableOfContents' ||
          child.name === 'BlockMath' ||
          child.name === 'FencedCode'
        ) {
          const range = fullLines(doc, child);
          if (intersects(query, range))
            units.set(`${range.from}:${range.to}:${child.name}`, {
              ...range,
              node: child,
              kind:
                child.name === 'Table'
                  ? 'table'
                  : child.name === 'BlockMath'
                    ? 'math'
                    : child.name === 'FencedCode'
                      ? 'diagram'
                      : 'toc',
            });
        } else if (child.name === 'FootnoteDefinition') {
          const range = fullLines(doc, child);
          if (intersects(query, range))
            units.set(`${range.from}:${range.to}:footnote`, {
              ...range,
              node: child,
              kind: 'footnote',
            });
          nestedTables(child);
        } else nestedTables(child);
      }
    };
    tree.iterate({
      // Include boundary nodes in the walk, then apply exact source intersection.
      from: Math.max(0, query.from - 1),
      to: Math.min(doc.length, query.to + 1),
      enter(ref) {
        const node = ref.node;
        let kind: EditingUnit['kind'];
        let level: number | undefined;
        let raw = false;
        if (node.name === 'ListItem' && !hasAncestor(node, 'ListItem')) kind = 'list-item';
        else if (/^(?:ATX|Setext)Heading[1-6]$/.test(node.name)) {
          kind = 'heading';
          level = Number(node.name.at(-1));
        } else if (node.name === 'HorizontalRule') kind = 'hr';
        else if (node.name === 'Table') kind = 'table';
        else if (node.name === 'FootnoteDefinition') kind = 'footnote';
        else if (node.name === 'Frontmatter') kind = 'metadata';
        else if (node.name === 'TableOfContents') kind = 'toc';
        else if (node.name === 'BlockMath') kind = 'math';
        else if (node.name === 'FencedCode' && diagramSource(doc, node)) kind = 'diagram';
        else if (
          node.name === 'QuoteMark' &&
          calloutsEnabled &&
          /^[ \t]*(?:>[ \t]*)+\r?$/.test(doc.lineAt(node.from).text) &&
          calloutContext(doc, node)
        )
          kind = 'quote';
        else if (node.name === 'Paragraph') {
          if (hasAncestor(node, 'Blockquote')) kind = 'quote';
        } else if (protectedNodes.has(node.name)) {
          raw =
            !isCommentBlock(doc, node) &&
            !(
              node.name === 'HTMLBlock' &&
              node.to - node.from <= 65536 &&
              htmlImage(doc.sliceString(node.from, node.to))
            );
          if (!raw && hasAncestor(node, 'Blockquote')) kind = 'quote';
        } else return;

        const range = fullLines(doc, node);
        if (intersects(query, range)) {
          const key = `${range.from}:${range.to}:${kind ?? 'source'}`;
          units.set(key, { ...range, node, kind, level, raw });
        }
        if (kind === 'list-item' || kind === 'footnote') nestedTables(node);
        return false;
      },
    });
  }
  return [...units.values()].sort((a, b) => a.from - b.from || a.to - b.to);
}

/** Complete editing units touched by a transaction or old/new selection. */
export function affectedUnits(
  doc: Text,
  tree: Tree,
  ranges: readonly SourceRange[],
): SourceRange[] {
  if (!ranges.length) return [];
  const normalized = sortedRanges(ranges, doc.length);
  const units = editingUnits(doc, tree, normalized);
  // Gaps (including blank lines and an unparsed suffix) still need clearing of
  // mapped decorations after edits. Only their touched logical lines are added.
  return sortedRanges(
    [
      ...units.map(({ from, to }) => ({ from, to })),
      ...normalized.map((range) => fullLines(doc, range)),
    ],
    doc.length,
  );
}

/** A sufficient proof that changing only selection cannot change presentation. */
export function selectionPresentationUnchanged(
  doc: Text,
  tree: Tree,
  before: EditorSelection,
  after: EditorSelection,
  config: RenderConfig,
): boolean {
  if (config.sourceMode) return true;
  const parsedTo = Math.min(doc.length, tree.length, config.parsedTo ?? doc.length);
  const references = config.references ?? buildReferenceIndex(doc, tree, parsedTo);
  const footnotes = config.footnotes ?? buildFootnoteIndex(doc, tree, parsedTo);
  // A quote's Paragraph starts after its marker, but its editing unit owns the
  // full line. Query that line so a cursor in `>` or indentation still finds it.
  const queries = [...before.ranges, ...after.ranges].map((range) => fullLines(doc, range));
  function inlineUnchanged(node: SyntaxNode): boolean {
    return inlinePresentationUnchanged(
      inlineSemanticSpans(
        doc,
        node,
        parsedTo,
        references,
        footnotes,
        config.typography,
        config.formatting,
      ),
      before.ranges,
      after.ranges,
    );
  }
  for (const unit of editingUnits(doc, tree, queries, config.calloutsEnabled !== false)) {
    if (
      unit.raw ||
      unit.node.to > parsedTo ||
      unit.to > parsedTo ||
      (unit.kind === 'diagram' &&
        (config.diagramsEnabled === false || (unit.node.to >= parsedTo && parsedTo < doc.length)))
    )
      continue;
    if (unit.kind) {
      if (
        (unit.kind === 'metadata' ||
          unit.kind === 'toc' ||
          unit.kind === 'math' ||
          unit.kind === 'diagram' ||
          unit.kind === 'table' ||
          unit.kind === 'footnote' ||
          config.revealFocusedBlocks !== false) &&
        isActive(unit, before) !== isActive(unit, after)
      )
        return false;
    } else if (!inlineUnchanged(unit.node)) return false;
  }
  return true;
}

function children(node: SyntaxNode): SyntaxNode[] {
  const result: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) result.push(child);
  return result;
}

function collectInline(
  doc: Text,
  root: SyntaxNode,
  parsedTo: number,
  selection?: EditorSelection,
  references?: ReferenceIndex,
  footnotes?: FootnoteIndex,
  typography: SmartPunctuationMode = 'off',
  formatting?: Readonly<FormattingOptions>,
): InlineProjection {
  return projectInline(
    inlineSemanticSpans(doc, root, parsedTo, references, footnotes, typography, formatting),
    selection?.ranges,
  );
}

function protectedCode(doc: Text, root: SyntaxNode): SourceRange[] {
  const ranges: SourceRange[] = [];
  function visit(node: SyntaxNode): void {
    if (
      node.name === 'FencedCode' ||
      node.name === 'CodeBlock' ||
      node.name === 'BlockMath' ||
      (node !== root &&
        (node.name === 'Table' ||
          node.name === 'TableOfContents' ||
          node.name === 'FootnoteDefinition'))
    ) {
      ranges.push(fullLines(doc, node));
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
  }
  visit(root);
  return sortedRanges(ranges, doc.length);
}

/** All segments end on a logical line and never include a protected code line. */
function segmentsAroundCode(doc: Text, unit: EditingUnit): SourceRange[] {
  const protectedRanges = protectedCode(doc, unit.node);
  const segments: SourceRange[] = [];
  let from = unit.from;
  for (const protectedRange of protectedRanges) {
    if (from < protectedRange.from) {
      const previousLine = doc.lineAt(Math.max(from, protectedRange.from - 1));
      if (from < previousLine.to) segments.push({ from, to: previousLine.to });
    }
    from = protectedRange.to < doc.length ? protectedRange.to + 1 : protectedRange.to;
  }
  if (from < unit.to) segments.push({ from, to: unit.to });
  return segments;
}

function containerDepth(node: SyntaxNode): number {
  let depth = 0;
  for (let current: SyntaxNode | null = node; current; current = current.parent) {
    if (current.name === 'ListItem' || current.name === 'Blockquote') depth += 1;
  }
  return depth;
}

function quoteDepth(node: SyntaxNode): number {
  let depth = 0;
  for (let current: SyntaxNode | null = node; current; current = current.parent) {
    if (current.name === 'Blockquote') depth += 1;
  }
  return depth;
}

function structuralData(tree: Tree, range: SourceRange) {
  const marks: StructuralMark[] = [];
  const containers: Array<SourceRange & { depth: number; quoteDepth: number }> = [];
  const blocks: NestedBlock[] = [];
  const tasks: SourceRange[] = [];
  tree.iterate({
    from: range.from,
    to: range.to,
    enter(ref) {
      if (ref.name === 'TaskMarker') tasks.push({ from: ref.from, to: ref.to });
      if (ref.name === 'ListItem' || ref.name === 'Blockquote')
        containers.push({
          from: ref.from,
          to: ref.to,
          depth: containerDepth(ref.node),
          quoteDepth: quoteDepth(ref.node),
        });
      if (/^(?:ATX|Setext)Heading[1-6]$/.test(ref.name))
        blocks.push({
          from: ref.from,
          to: ref.to,
          kind: 'heading',
          headingLevel: Number(ref.name.at(-1)),
        });
      else if (ref.name === 'HorizontalRule')
        blocks.push({ from: ref.from, to: ref.to, kind: 'hr' });
      if (
        (ref.name === 'HeaderMark' ||
          ref.name === 'ListMark' ||
          ref.name === 'QuoteMark' ||
          ref.name === 'FootnoteDefinitionMark' ||
          ref.name === 'FootnoteIndent') &&
        ref.from >= range.from &&
        ref.to <= range.to
      )
        marks.push({
          from: ref.from,
          to: ref.to,
          name: ref.name,
          ...(ref.name === 'HeaderMark' && ref.node.parent?.name.startsWith('SetextHeading')
            ? { setextUnderline: true }
            : {}),
        });
      if (ref.name === 'FencedCode' || ref.name === 'CodeBlock') return false;
    },
  });
  return { marks, containers, blocks, tasks };
}

function sourceRuns(
  doc: Text,
  range: SourceRange,
  hidden: readonly SourceRange[],
  marks: readonly StyleMark[],
  replacements: readonly InlineTextDecision[] = [],
): PreviewRun[] {
  const hiddenHere = hidden.filter((item) => item.from < range.to && item.to > range.from);
  const stylesHere = marks.filter((item) => item.from < range.to && item.to > range.from);
  const replacementsHere = replacements.filter(
    (item) => item.from < range.to && item.to > range.from,
  );
  const boundaries = new Set([range.from, range.to]);
  for (const item of [...hiddenHere, ...stylesHere, ...replacementsHere]) {
    boundaries.add(Math.max(range.from, item.from));
    boundaries.add(Math.min(range.to, item.to));
  }
  const positions = [...boundaries].sort((a, b) => a - b);
  const orderedHidden = [...hiddenHere].sort((a, b) => a.from - b.from);
  const starts = stylesHere
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.from - b.item.from || a.index - b.index);
  const ends = [...stylesHere].sort((a, b) => a.to - b.to);
  const orderedReplacements = [...replacementsHere].sort((a, b) => a.from - b.from);
  const counts = new Map<StyleMark['style'], number>();
  const links = new Set<StyleMark>();
  let hideIndex = 0,
    hiddenTo = -1,
    startIndex = 0,
    endIndex = 0,
    replacementIndex = 0;
  const result: PreviewRun[] = [];
  for (let i = 1; i < positions.length; i += 1) {
    const from = positions[i - 1]!;
    const to = positions[i]!;
    while (endIndex < ends.length && ends[endIndex]!.to <= from) {
      const item = ends[endIndex++]!;
      if (item.from < from) {
        counts.set(item.style, (counts.get(item.style) ?? 0) - 1);
        links.delete(item);
      }
    }
    while (startIndex < starts.length && starts[startIndex]!.item.from <= from) {
      const item = starts[startIndex++]!.item;
      if (item.to > from) {
        counts.set(item.style, (counts.get(item.style) ?? 0) + 1);
        if (item.style === 'link') links.add(item);
      }
    }
    while (hideIndex < orderedHidden.length && orderedHidden[hideIndex]!.from <= from)
      hiddenTo = Math.max(hiddenTo, orderedHidden[hideIndex++]!.to);
    if (from === to || hiddenTo >= to) continue;
    const styles = styleOrder.filter((style) => (counts.get(style) ?? 0) > 0);
    const link = links.values().next().value;
    const href = link?.href;
    while (
      replacementIndex < orderedReplacements.length &&
      orderedReplacements[replacementIndex]!.to <= from
    )
      replacementIndex++;
    const candidate = orderedReplacements[replacementIndex];
    const replacement =
      candidate && candidate.from <= from && candidate.to >= to ? candidate : undefined;
    if (replacement && replacement.from !== from) continue;
    const runTo = replacement?.to ?? to;
    const previous = result.at(-1);
    if (
      previous &&
      !replacement &&
      !previous.atomic &&
      previous.to === from &&
      previous.href === href &&
      previous.reference === link?.reference &&
      previous.title === link?.title &&
      previous.styles.join(',') === styles.join(',')
    ) {
      previous.to = to;
      previous.text += doc.sliceString(from, to);
    } else {
      result.push({
        from,
        to: runTo,
        text: replacement?.text ?? doc.sliceString(from, to),
        styles,
        ...(replacement ? { atomic: true } : {}),
        ...(replacement?.kind === 'footnote' && replacement.label !== undefined
          ? { footnote: replacement.label }
          : {}),
        ...(replacement?.kind === 'math' ? { math: replacement.text } : {}),
        ...(replacement?.kind === 'image' ? { image: replacement.image } : {}),
        ...(href === undefined ? {} : { href }),
        ...(link?.reference === undefined ? {} : { reference: link.reference }),
        ...(link?.title === undefined ? {} : { title: link.title }),
      });
    }
  }
  return result;
}

function previewLines(
  doc: Text,
  tree: Tree,
  unit: EditingUnit,
  segment: SourceRange,
  inline: InlineProjection,
  listNumbers: ListNumberIndex,
): PreviewLine[] {
  const { marks, containers, blocks, tasks } = structuralData(tree, segment);
  const tasksByLine = new Map(tasks.map((task) => [doc.lineAt(task.from).number, task]));
  const marksByLine = new Map<number, StructuralMark[]>();
  for (const mark of marks) {
    const number = doc.lineAt(mark.from).number;
    const existing = marksByLine.get(number);
    if (existing) existing.push(mark);
    else marksByLine.set(number, [mark]);
  }
  const hiddenInSegment = inline.hiddenRanges
    .filter((range) => range.from < segment.to && range.to > segment.from)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const stylesInSegment = inline.styleMarks
    .filter((range) => range.from < segment.to && range.to > segment.from)
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const widgetsInSegment = inline.inlineWidgets
    .filter((range) => range.from < segment.to && range.to > segment.from)
    .sort((a, b) => a.from - b.from);
  const collapsedRanges = [...hiddenInSegment, ...widgetsInSegment].sort((a, b) => a.from - b.from);
  const codeContinuations = new Set<number>();
  for (const replacement of widgetsInSegment)
    if (
      replacement.kind === 'code-space' &&
      doc.sliceString(replacement.from, replacement.to) === '\n'
    )
      codeContinuations.add(replacement.to);
  for (const hidden of hiddenInSegment)
    if (
      hidden.kind === 'code' &&
      hidden.to === hidden.from + 1 &&
      doc.sliceString(hidden.from, hidden.to) === '\n'
    )
      codeContinuations.add(hidden.to);
  containers.sort((a, b) => a.from - b.from || a.to - b.to);
  blocks.sort((a, b) => a.from - b.from || a.to - b.to);
  let hiddenIndex = 0;
  let styleIndex = 0;
  let widgetIndex = 0,
    collapsedIndex = 0,
    collapsedTo = -1;
  let containerIndex = 0;
  let blockIndex = 0;
  let activeHidden: HiddenRange[] = [];
  let activeStyles: StyleMark[] = [];
  let activeWidgets: typeof widgetsInSegment = [];
  let activeContainers: typeof containers = [];
  let activeBlocks: NestedBlock[] = [];
  const lines: PreviewLine[] = [];
  let continued = false;
  const first = doc.lineAt(segment.from).number;
  const last = doc.lineAt(segment.to).number;
  for (let number = first; number <= last; number += 1) {
    const line = doc.line(number);
    const onLine = marksByLine.get(number) ?? [];
    const task = tasksByLine.get(number);
    activeHidden = activeHidden.filter((range) => range.to > line.from);
    activeStyles = activeStyles.filter((range) => range.to > line.from);
    activeWidgets = activeWidgets.filter((range) => range.to > line.from);
    activeContainers = activeContainers.filter((range) => range.to >= line.from);
    activeBlocks = activeBlocks.filter((range) => range.to > line.from);
    while (hiddenIndex < hiddenInSegment.length && hiddenInSegment[hiddenIndex]!.from < line.to)
      activeHidden.push(hiddenInSegment[hiddenIndex++]!);
    while (styleIndex < stylesInSegment.length && stylesInSegment[styleIndex]!.from < line.to)
      activeStyles.push(stylesInSegment[styleIndex++]!);
    while (widgetIndex < widgetsInSegment.length && widgetsInSegment[widgetIndex]!.from <= line.to)
      activeWidgets.push(widgetsInSegment[widgetIndex++]!);
    while (containerIndex < containers.length && containers[containerIndex]!.from <= line.to)
      activeContainers.push(containers[containerIndex++]!);
    while (blockIndex < blocks.length && blocks[blockIndex]!.from <= line.to)
      activeBlocks.push(blocks[blockIndex++]!);
    const hidden: SourceRange[] = [...activeHidden];
    if (task) {
      let to = task.to;
      while (to < line.to && /[ \t]/.test(doc.sliceString(to, to + 1))) to++;
      hidden.push({ from: task.from, to });
    }
    const listMark = onLine.find((mark) => mark.name === 'ListMark');
    const headerMarks = onLine.filter((mark) => mark.name === 'HeaderMark');
    if (headerMarks.some((mark) => mark.setextUnderline)) {
      continued = false;
      continue;
    }

    // Structural nodes determine which prefixes exist. Only adjacent whitespace
    // is trimmed; punctuation inside content never gets reparsed by a regexp.
    let contentFrom = line.from;
    const indent = codeContinuations.has(line.from)
      ? 0
      : (/^[ \t]*/.exec(line.text)?.[0].length ?? 0);
    contentFrom += indent;
    for (const mark of onLine) {
      if (codeContinuations.has(line.from)) continue;
      if (mark.from < contentFrom || /^[ \t]*$/.test(doc.sliceString(contentFrom, mark.from))) {
        contentFrom = Math.max(contentFrom, mark.to);
        while (contentFrom < line.to && /[ \t]/.test(doc.sliceString(contentFrom, contentFrom + 1)))
          contentFrom += 1;
      }
    }
    if (contentFrom > line.from) hidden.push({ from: line.from, to: contentFrom });
    const trailingHeader = headerMarks.find((mark) => mark.from >= contentFrom);
    if (trailingHeader) {
      let from = trailingHeader.from;
      while (from > contentFrom && /[ \t]/.test(doc.sliceString(from - 1, from))) from -= 1;
      hidden.push({ from, to: line.to });
    }
    const depth = activeContainers.reduce(
      (value, container) =>
        container.from <= line.to && container.to >= line.from
          ? Math.max(value, container.depth)
          : value,
      0,
    );
    const lineQuoteDepth = activeContainers.reduce(
      (value, container) =>
        container.from <= line.to && container.to >= line.from
          ? Math.max(value, container.quoteDepth)
          : value,
      0,
    );
    const block = activeBlocks.find(
      (candidate) => candidate.from <= line.to && candidate.to > line.from,
    );
    const nestedKind =
      block?.kind === 'hr'
        ? 'hr'
        : block?.kind === 'heading' && (unit.kind !== 'heading' || lineQuoteDepth > 0)
          ? 'heading'
          : lineQuoteDepth > 0
            ? 'quote'
            : undefined;
    const contentTo = activeWidgets.some(
      (widget) =>
        (widget.kind === 'softbreak' || widget.kind === 'code-space') &&
        widget.from === line.to &&
        widget.to === line.to + 1 &&
        widget.to <= segment.to,
    )
      ? line.to + 1
      : line.to;
    const entry: PreviewLine = {
      from: line.from,
      to: contentTo,
      runs:
        nestedKind === 'hr'
          ? []
          : sourceRuns(
              doc,
              { from: line.from, to: contentTo },
              hidden,
              activeStyles,
              activeWidgets,
            ),
      depth,
      ...(listMark
        ? {
            marker: doc.sliceString(listMark.from, listMark.to),
            ...(listNumberAt(listNumbers, listMark.from) &&
            listNumberAt(listNumbers, listMark.from) !== doc.sliceString(listMark.from, listMark.to)
              ? { displayMarker: listNumberAt(listNumbers, listMark.from) }
              : {}),
          }
        : {}),
      ...(nestedKind ? { kind: nestedKind } : {}),
      ...(nestedKind === 'heading' ? { headingLevel: block?.headingLevel } : {}),
      ...(lineQuoteDepth > 0 ? { quoteDepth: lineQuoteDepth } : {}),
      ...(task
        ? { task: { ...task, checked: doc.sliceString(task.from + 1, task.from + 2) !== ' ' } }
        : {}),
    };
    const previous = lines.at(-1);
    if (continued && previous) {
      previous.to = entry.to;
      previous.runs.push(...entry.runs);
    } else lines.push(entry);
    while (
      collapsedIndex < collapsedRanges.length &&
      collapsedRanges[collapsedIndex]!.from <= line.to
    )
      collapsedTo = Math.max(collapsedTo, collapsedRanges[collapsedIndex++]!.to);
    continued = collapsedTo > line.to;
  }
  return lines;
}

/** Exact local content identity, independent of an otherwise unchanged block's offset. */
function widgetKey(unit: EditingUnit, segment: SourceRange, lines: readonly PreviewLine[]): string {
  return JSON.stringify([
    unit.kind,
    unit.level,
    segment.to - segment.from,
    lines.map((line) => [
      line.from - segment.from,
      line.to - segment.from,
      line.marker,
      line.displayMarker,
      line.depth,
      line.kind,
      line.headingLevel,
      line.quoteDepth,
      line.task
        ? [line.task.from - segment.from, line.task.to - segment.from, line.task.checked]
        : null,
      line.runs.map((run) => [
        run.from - segment.from,
        run.to - segment.from,
        run.text,
        run.styles,
        run.href,
        run.reference,
        run.title,
        run.footnote,
        run.math,
        run.image,
        run.atomic,
      ]),
    ]),
  ]);
}

function tableDecision(
  doc: Text,
  unit: EditingUnit,
  parsedTo: number,
  references: ReferenceIndex,
  footnotes: FootnoteIndex,
  typography: SmartPunctuationMode = 'off',
  formatting?: Readonly<FormattingOptions>,
  listNumbers?: ListNumberIndex,
): BlockWidgetDecision | undefined {
  if (unit.node.to >= parsedTo && parsedTo < doc.length) return;
  const model = tableSource(doc, unit.node);
  if (!model) return;
  const rowNodes = children(unit.node).filter(
    (node) => node.name === 'TableHeader' || node.name === 'TableRow',
  );
  const rows = [model.header, ...model.rows].map((row, index) => {
    const nodes = children(rowNodes[index]!).filter((node) => node.name === 'TableCell');
    let nodeIndex = 0;
    const cells = row.cells.slice(0, model.columns).map((cell) => {
      while (nodes[nodeIndex] && nodes[nodeIndex]!.from < cell.from) nodeIndex++;
      const node =
        nodes[nodeIndex]?.from === cell.from && nodes[nodeIndex]?.to === cell.to
          ? nodes[nodeIndex++]
          : undefined;
      const inline = node
        ? collectInline(
            doc,
            node,
            parsedTo,
            undefined,
            references,
            footnotes,
            typography,
            formatting,
          )
        : { hiddenRanges: [], styleMarks: [], inlineWidgets: [] };
      const hidden: SourceRange[] = [...inline.hiddenRanges];
      // GFM consumes the pipe escape before inline parsing, including in code.
      const source = doc.sliceString(cell.from, cell.to);
      for (let offset = 0; offset < source.length; offset++) {
        if (source[offset] !== '|') continue;
        let slashes = 0;
        for (let previous = offset - 1; previous >= 0 && source[previous] === '\\'; previous--)
          slashes++;
        if (slashes % 2) hidden.push({ from: cell.from + offset - 1, to: cell.from + offset });
      }
      return {
        from: cell.from,
        to: cell.to,
        column: cell.column,
        missing: cell.missing,
        runs: sourceRuns(doc, cell, hidden, inline.styleMarks, inline.inlineWidgets),
      };
    });
    return { from: row.from, to: row.to, header: index === 0, cells };
  });
  const markers: Array<{ from: number; text: string }> = [];
  for (let parent = unit.node.parent; parent; parent = parent.parent)
    if (parent.name === 'ListItem') {
      const marker = children(parent).find((child) => child.name === 'ListMark');
      if (marker && doc.lineAt(marker.from).from === model.from)
        markers.push({
          from: marker.from,
          text:
            (listNumbers && listNumberAt(listNumbers, marker.from)) ??
            doc.sliceString(marker.from, marker.to),
        });
    }
  markers.sort((a, b) => a.from - b.from);
  const table = {
    alignments: model.alignments,
    depth: containerDepth(unit.node),
    quoteDepth: quoteDepth(unit.node),
    markers: markers.map((marker) => marker.text),
    rows,
  };
  return {
    from: unit.from,
    to: unit.to,
    kind: 'table',
    lines: [],
    table,
    key: JSON.stringify([
      'table',
      doc.sliceString(unit.from, unit.to),
      table.depth,
      table.quoteDepth,
      table.markers,
      table.rows.map((row) =>
        row.cells.map((cell) =>
          cell.runs.map((run) => [
            run.href,
            run.reference,
            run.title,
            run.footnote,
            run.math,
            run.image,
            run.footnote === undefined && !run.atomic ? undefined : run.text,
          ]),
        ),
      ),
    ]),
  };
}

/** Pure Markdown presentation decisions; all ranges remain original UTF-16 offsets. */
export function renderDecisions(
  doc: Text,
  tree: Tree,
  selection: EditorSelection,
  config: RenderConfig,
): RenderDecisions {
  const result = emptyDecisions();
  if (config.sourceMode) return result;
  const parsedTo = Math.min(doc.length, tree.length, config.parsedTo ?? doc.length);
  if (parsedTo <= 0) return result;
  const references = config.references ?? buildReferenceIndex(doc, tree, parsedTo);
  const footnotes = config.footnotes ?? buildFootnoteIndex(doc, tree, parsedTo);
  const listNumbers = config.listNumbers ?? buildListNumberIndex(doc, tree, parsedTo);
  for (const unit of editingUnits(doc, tree, config.scanRanges, config.calloutsEnabled !== false)) {
    if (
      unit.raw ||
      unit.node.to > parsedTo ||
      unit.to > parsedTo ||
      (unit.kind === 'diagram' &&
        (config.diagramsEnabled === false || (unit.node.to >= parsedTo && parsedTo < doc.length)))
    )
      continue;
    if (!unit.kind) {
      const inline = collectInline(
        doc,
        unit.node,
        parsedTo,
        selection,
        references,
        footnotes,
        config.typography,
        config.formatting,
      );
      result.hiddenRanges.push(...inline.hiddenRanges);
      result.styleMarks.push(...inline.styleMarks);
      result.inlineWidgets.push(...inline.inlineWidgets);
      continue;
    }
    if (
      (unit.kind === 'metadata' ||
        unit.kind === 'toc' ||
        unit.kind === 'math' ||
        unit.kind === 'diagram' ||
        unit.kind === 'table' ||
        unit.kind === 'footnote' ||
        config.revealFocusedBlocks !== false) &&
      isActive(unit, selection)
    )
      continue;
    if (
      unit.kind === 'table' ||
      unit.kind === 'footnote' ||
      unit.kind === 'toc' ||
      unit.kind === 'math' ||
      unit.kind === 'diagram'
    ) {
      let parentActive = false;
      for (let parent = unit.node.parent; parent; parent = parent.parent)
        if (
          ((parent.name === 'ListItem' && config.revealFocusedBlocks !== false) ||
            parent.name === 'FootnoteDefinition') &&
          isActive(fullLines(doc, parent), selection)
        )
          parentActive = true;
      if (parentActive) continue;
      if (unit.kind === 'diagram') {
        const source = diagramSource(doc, unit.node),
          context =
            config.calloutsEnabled === false ? undefined : calloutContext(doc, unit.node, parsedTo);
        if (source)
          result.blockWidgets.push({
            from: unit.from,
            to: unit.to,
            kind: 'diagram',
            lines: [],
            diagram: {
              code: source.code,
              offset: source.from - unit.from,
              editOffset: (unit.node.getChild('CodeText')?.from ?? source.bodyFrom) - unit.from,
            },
            ...(context ? { callout: { type: context.type, header: false } } : {}),
            key: JSON.stringify(['diagram', doc.sliceString(unit.from, unit.to), context?.type]),
          });
        continue;
      }
      if (unit.kind === 'math') {
        const source = mathSource(doc, unit.node);
        if (source)
          result.blockWidgets.push({
            from: unit.from,
            to: unit.to,
            kind: 'math',
            lines: [],
            math: { tex: source.tex, offset: source.from - unit.from },
            key: JSON.stringify(['math', doc.sliceString(unit.from, unit.to)]),
          });
        continue;
      }
      if (unit.kind === 'table') {
        const table = tableDecision(
          doc,
          unit,
          parsedTo,
          references,
          footnotes,
          config.typography,
          config.formatting,
          listNumbers,
        );
        if (table) {
          const context =
            config.calloutsEnabled === false ? undefined : calloutContext(doc, unit.node, parsedTo);
          const callout = context ? { type: context.type, header: false } : undefined;
          result.blockWidgets.push(
            callout ? { ...table, callout, key: JSON.stringify([table.key, callout]) } : table,
          );
        }
        continue;
      }
    }
    if (unit.kind === 'metadata' || unit.kind === 'toc') {
      const metadata = unit.kind === 'metadata' ? metadataSummary(doc, unit.node) : undefined;
      const outline =
        unit.kind === 'toc'
          ? (config.outline ?? buildDocumentOutline(doc, tree, parsedTo, references))
          : undefined;
      const directory = outline
        ? {
            entries: outline.entries.map((entry, index) => {
              if (config.typography !== 'render' && config.formatting?.renderHtmlBreaks !== false)
                return entry;
              let heading: SyntaxNode | null = tree.resolveInner(outline.headings[index]!.from, 1);
              while (heading && !/^(?:ATX|Setext)Heading[1-6]$/.test(heading.name))
                heading = heading.parent;
              return heading
                ? {
                    ...entry,
                    text: headingText(
                      doc,
                      heading,
                      references,
                      config.typography,
                      config.formatting,
                    ),
                  }
                : entry;
            }),
            complete: parsedTo >= doc.length,
          }
        : undefined;
      result.blockWidgets.push({
        from: unit.from,
        to: unit.to,
        kind: unit.kind,
        lines: [],
        key: JSON.stringify([unit.kind, doc.sliceString(unit.from, unit.to), metadata, directory]),
        ...(metadata ? { metadata } : {}),
        ...(directory ? { directory } : {}),
      });
      continue;
    }
    const definition =
      unit.kind === 'footnote' ? footnotes.definitionAt(unit.node.from) : undefined;
    if (unit.kind === 'footnote' && !definition?.hasContent) continue;
    const inline = collectInline(
      doc,
      unit.node,
      parsedTo,
      undefined,
      references,
      footnotes,
      config.typography,
      config.formatting,
    );
    const context =
      config.calloutsEnabled === false ? undefined : calloutContext(doc, unit.node, parsedTo);
    for (const segment of segmentsAroundCode(doc, unit)) {
      const callout = context
        ? {
            type: context.type,
            header: context.marker.from >= segment.from && context.marker.to <= segment.to,
            ...(unit.node.name === 'QuoteMark' ? { gap: true } : {}),
          }
        : undefined;
      const markerLine = context ? doc.lineAt(context.marker.from).from : undefined;
      const lines = (
        unit.kind === 'hr' ? [] : previewLines(doc, tree, unit, segment, inline, listNumbers)
      ).filter((line) => !(callout?.header && line.from === markerLine));
      // Empty headings and marker-only list/quote units stay easy to edit.
      if (
        unit.kind !== 'hr' &&
        unit.kind !== 'footnote' &&
        !callout?.header &&
        !callout?.gap &&
        !lines.some(
          (line) => line.kind === 'hr' || line.runs.some((run) => run.image || /\S/.test(run.text)),
        )
      )
        continue;
      const note = definition ? footnotes.note(definition.label) : undefined;
      const winning =
        definition && footnotes.definition(definition.label)?.from === definition.from;
      const footnote = definition
        ? {
            label: definition.label,
            sourceLabel: definition.sourceLabel,
            ...(winning && note ? { number: note.number } : {}),
            references: winning ? (note?.references.length ?? 0) : 0,
            header: segment.from === unit.from,
          }
        : undefined;
      result.blockWidgets.push({
        ...segment,
        kind: unit.kind,
        key:
          footnote || callout
            ? JSON.stringify([widgetKey(unit, segment, lines), footnote, callout])
            : widgetKey(unit, segment, lines),
        ...(footnote ? { footnote } : {}),
        ...(callout ? { callout } : {}),
        ...(unit.level ? { level: unit.level } : {}),
        lines,
      });
    }
  }
  result.hiddenRanges.sort(
    (a, b) => a.from - b.from || a.to - b.to || a.kind.localeCompare(b.kind),
  );
  result.styleMarks.sort(
    (a, b) => a.from - b.from || a.to - b.to || a.style.localeCompare(b.style),
  );
  result.blockWidgets.sort((a, b) => a.from - b.from || a.to - b.to);
  result.inlineWidgets.sort((a, b) => a.from - b.from || a.to - b.to);
  return result;
}
