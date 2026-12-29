import {
  EditorSelection,
  Facet,
  Prec,
  RangeSet,
  RangeValue,
  StateEffect,
  StateField,
  type ChangeDesc,
  type EditorState,
  type Extension,
  type Range,
  type Transaction,
  type Text,
} from '@codemirror/state';
import { language, syntaxTree } from '@codemirror/language';
import { parsedThrough, referenceState } from '../reference-state';
import { footnoteState } from '../footnote-state';
import { calloutState } from '../callout-state';
import { listNumberState } from '../list-number-state';
import { outlineState } from '../outline-state';
import { mathState, mathLayoutChanged } from '../math-state';
import { mathRendering } from '../math/view';
import { diagramState, diagramLayoutChanged } from '../diagram-state';
import { diagramRendering } from '../diagram/view';
import { imageDocumentState, imageLayoutChanged } from '../image-context';
import { imageRendering } from '../images/view';
import { completeOutline } from '../heading-navigation';
import { footnoteNavigation } from '../footnote-navigation';
import { linkNavigation, linkTitle } from '../link-navigation';
import {
  Decoration,
  Direction,
  EditorView,
  ViewPlugin,
  keymap,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view';
import type { Tree } from '@lezer/common';
import { affectedUnits, renderDecisions, selectionPresentationUnchanged } from './decisions';
import { blockPointerSelection, createBlockWidget } from './widgets';
import { createInlineTextWidget } from './inline-widgets';
import { isFixedMarkdownGrammar } from '../markdown-parser';
import { smartPunctuationMode } from '../input-options';
import { syntaxOptions } from '../syntax-options';
import { formattingOptions } from '../formatting-options';
import type { FormattingOptions } from '../../../shared/markdown/formatting-options';
import { paragraphIndentPositions } from '../../../shared/markdown/paragraph-layout';
import { captureLayoutAnchor, setLayoutAnchor } from '../layout-anchor';
import type { SyntaxOptions } from '../../../shared/markdown/syntax-options';
import type { SmartPunctuationMode } from '../../../shared/markdown/smart-punctuation';
import { keyboardGeometry } from './keyboard-geometry';
import type {
  BlockWidgetDecision,
  HiddenRange,
  RenderDecisions,
  SourceRange,
  StyleMark,
  InlineTextDecision,
} from './types';

export interface LivePreviewOptions {
  sourceMode?: boolean;
  revealFocusedBlocks?: boolean;
}

const configuration = Facet.define<LivePreviewOptions, Required<LivePreviewOptions>>({
  combine(values) {
    return {
      sourceMode: values.at(-1)?.sourceMode ?? false,
      revealFocusedBlocks: values.at(-1)?.revealFocusedBlocks ?? true,
    };
  },
});

export const previewConfiguration = configuration;
export const setSourceMode = StateEffect.define<boolean>();
/** Public state adapter: tests and non-DOM input adapters use the same lifecycle. */
export const setPreviewComposing = StateEffect.define<boolean>();
/** Reconcile the accumulated composition units without requiring another key. */
export const reconcilePreview = StateEffect.define<void>();

type Payload =
  | { type: 'hidden'; value: HiddenRange }
  | { type: 'style'; value: StyleMark }
  | { type: 'inline'; value: InlineTextDecision }
  | { type: 'block'; value: BlockWidgetDecision };

function shiftBlock(value: BlockWidgetDecision, offset: number): BlockWidgetDecision {
  return {
    ...value,
    from: value.from + offset,
    to: value.to + offset,
    ...(value.table
      ? {
          table: {
            ...value.table,
            rows: value.table.rows.map((row) => ({
              ...row,
              from: row.from + offset,
              to: row.to + offset,
              cells: row.cells.map((cell) => ({
                ...cell,
                from: cell.from + offset,
                to: cell.to + offset,
                runs: cell.runs.map((run) => ({
                  ...run,
                  from: run.from + offset,
                  to: run.to + offset,
                })),
              })),
            })),
          },
        }
      : {}),
    lines: value.lines.map((line) => ({
      ...line,
      from: line.from + offset,
      to: line.to + offset,
      ...(line.task
        ? { task: { ...line.task, from: line.task.from + offset, to: line.task.to + offset } }
        : {}),
      runs: line.runs.map((run) => ({
        ...run,
        from: run.from + offset,
        to: run.to + offset,
      })),
    })),
  };
}

/** Payload coordinates are relative to the RangeSet range's current start. */
class DecisionValue extends RangeValue {
  override startSide = 1;
  override endSide = -1;

  constructor(readonly payload: Payload) {
    super();
    if (payload.type === 'block') {
      this.startSide = -1;
      this.endSide = 1;
    }
  }

  absolute(from: number, to: number): Payload {
    const { payload } = this;
    if (payload.type === 'block')
      return { type: 'block', value: { ...shiftBlock(payload.value, from), from, to } };
    if (payload.type === 'inline') return { type: 'inline', value: { ...payload.value, from, to } };
    return payload.type === 'hidden'
      ? { type: 'hidden', value: { ...payload.value, from, to } }
      : { type: 'style', value: { ...payload.value, from, to } };
  }

  static at(payload: Payload): Range<DecisionValue> {
    const { from, to } = payload.value;
    const relative: Payload =
      payload.type === 'block'
        ? { type: 'block', value: shiftBlock(payload.value, -from) }
        : payload.type === 'inline'
          ? { type: 'inline', value: { ...payload.value, from: 0, to: to - from } }
          : payload.type === 'hidden'
            ? { type: 'hidden', value: { ...payload.value, from: 0, to: to - from } }
            : { type: 'style', value: { ...payload.value, from: 0, to: to - from } };
    return new DecisionValue(relative).range(from, to);
  }
}

function emptyDecisions(): RenderDecisions {
  return { hiddenRanges: [], styleMarks: [], blockWidgets: [], inlineWidgets: [] };
}

function decisionRanges(decisions: RenderDecisions): Range<DecisionValue>[] {
  return [
    ...decisions.hiddenRanges.map((value) => DecisionValue.at({ type: 'hidden', value })),
    ...decisions.styleMarks.map((value) => DecisionValue.at({ type: 'style', value })),
    ...decisions.inlineWidgets.map((value) => DecisionValue.at({ type: 'inline', value })),
    ...decisions.blockWidgets.map((value) => DecisionValue.at({ type: 'block', value })),
  ];
}

const hiddenDecoration = Decoration.replace({ inclusiveStart: false, inclusiveEnd: false });
const styleDecorations = new Map<string, Decoration>();

function styleDecoration(mark: StyleMark): Decoration {
  const style = mark.style;
  if (style === 'link')
    return Decoration.mark({
      class: 'cm-md-link',
      inclusive: true,
      attributes: {
        title: linkTitle(mark),
        ...(mark.href === undefined ? {} : { 'data-preview-href': mark.href }),
        ...(mark.reference === undefined ? {} : { 'data-reference-label': mark.reference }),
      },
    });
  let value = styleDecorations.get(style);
  if (!value) {
    // Replacement widgets at an identical endpoint must remain inside the mark.
    // Decisions still own the exact source range; inclusivity only orders its
    // boundary against CM's replacement boundaries when building the DOM.
    value = Decoration.mark({ class: `cm-md-${style}`, inclusive: true });
    styleDecorations.set(style, value);
  }
  return value;
}

function decorationsFor(decisions: RenderDecisions): Range<Decoration>[] {
  return [
    ...decisions.hiddenRanges.map((range) => hiddenDecoration.range(range.from, range.to)),
    ...decisions.styleMarks.map((range) => styleDecoration(range).range(range.from, range.to)),
    ...decisions.inlineWidgets.map((range) =>
      Decoration.replace({
        widget: createInlineTextWidget(
          range,
          (view) => view.state.field(previewState, false)?.composing ?? false,
        ),
        inclusiveStart: false,
        inclusiveEnd: false,
      }).range(range.from, range.to),
    ),
    ...decisions.blockWidgets.map((range) =>
      Decoration.replace({
        widget: createBlockWidget(
          range,
          (view) => view.state.field(previewState, false)?.composing ?? false,
        ),
        block: true,
        inclusiveStart: true,
        inclusiveEnd: true,
      }).range(range.from, range.to),
    ),
  ];
}

function layoutDecorationsFor(doc: Text, decisions: RenderDecisions): Range<Decoration>[] {
  return decorationsFor({
    hiddenRanges: decisions.hiddenRanges.filter((range) => doc.lineAt(range.from).to < range.to),
    styleMarks: [],
    blockWidgets: decisions.blockWidgets,
    inlineWidgets: decisions.inlineWidgets.filter(
      (range) => doc.lineAt(range.from).to < range.to || /[\r\n]/.test(range.text),
    ),
  });
}

const sourceHeadingMarks = Array.from({ length: 6 }, (_value, index) =>
  Decoration.line({ class: `cm-md-source-heading-${index + 1}` }),
);

/** Source typography owns geometry, so it must freeze during IME too. */
function headingDecorationsFor(
  doc: Text,
  tree: Tree,
  parsedTo: number,
  ranges: readonly SourceRange[],
): Range<Decoration>[] {
  const result: Range<Decoration>[] = [];
  const seen = new Set<number>();
  for (const range of ranges)
    tree.iterate({
      from: range.from,
      to: range.to,
      enter(node) {
        if (/^(?:ATX|Setext)Heading[1-6]$/.test(node.name)) {
          if (
            node.to <= parsedTo &&
            node.from < range.to &&
            node.to > range.from &&
            node.from < node.to
          ) {
            const first = doc.lineAt(node.from).number;
            const last = doc.lineAt(node.to - 1).number;
            for (let number = first; number <= last; number++) {
              const from = doc.line(number).from;
              if (seen.has(from)) continue;
              seen.add(from);
              result.push(sourceHeadingMarks[Number(node.name.at(-1)) - 1].range(from));
            }
          }
          return false;
        }
        if (['Paragraph', 'FencedCode', 'CodeBlock', 'HTMLBlock', 'Table'].includes(node.name))
          return false;
      },
    });
  return result;
}

function withoutHeadingLines(set: DecorationSet, ranges: readonly SourceRange[]): DecorationSet {
  let result = set;
  for (const range of ranges)
    result = result.update({
      filterFrom: range.from,
      filterTo: range.to,
      filter: (from) => from < range.from || (from >= range.to && range.from !== range.to),
    });
  return result;
}

function compareRanges(a: SourceRange, b: SourceRange): number {
  return a.from - b.from || a.to - b.to;
}

function mergeRanges(ranges: readonly SourceRange[], length: number): SourceRange[] {
  const sorted = ranges
    .map(({ from, to }) => ({
      from: Math.max(0, Math.min(length, from)),
      to: Math.max(0, Math.min(length, to)),
    }))
    .sort(compareRanges);
  const result: SourceRange[] = [];
  for (const range of sorted) {
    const previous = result.at(-1);
    if (previous && range.from <= previous.to) previous.to = Math.max(previous.to, range.to);
    else result.push(range);
  }
  return result;
}

function mapRange(range: SourceRange, changes: ChangeDesc): SourceRange {
  return {
    from: changes.mapPos(range.from, -1),
    to: changes.mapPos(range.to, 1),
  };
}

/** Inclusive block values can survive a full deletion as a zero-width widget. */
function mapNonempty<T extends RangeValue>(set: RangeSet<T>, changes: ChangeDesc): RangeSet<T> {
  let mapped = set.map(changes);
  changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    mapped = mapped.update({
      filterFrom: fromB,
      filterTo: toB,
      filter: (from, to) => from < to,
    });
  });
  return mapped;
}

/** Return only newly covered, nonempty intervals from two sorted range unions. */
function unscannedRanges(
  ranges: readonly SourceRange[],
  scanned: readonly SourceRange[],
): SourceRange[] {
  const result: SourceRange[] = [];
  let scan = 0;
  for (const range of ranges) {
    let from = range.from;
    while (scan < scanned.length && scanned[scan].to <= from) scan++;
    for (let index = scan; index < scanned.length && scanned[index].from < range.to; index++) {
      const covered = scanned[index];
      if (covered.from > from) result.push({ from, to: Math.min(covered.from, range.to) });
      from = Math.max(from, covered.to);
      if (from >= range.to) break;
    }
    if (from < range.to) result.push({ from, to: range.to });
  }
  return result;
}

/**
 * Close grammar dependencies across old/new unit boundaries. For example, a
 * removed opening fence can change several later fences' roles. Query only the
 * advancing frontier in each tree, rather than every root child on every key.
 */
function structuralChangeRanges(
  previous: PreviewState,
  transaction: Transaction,
  tree: Tree,
  initial: readonly SourceRange[],
): SourceRange[] {
  const before = transaction.startState;
  const after = transaction.state;
  const inverse = transaction.changes.invertedDesc;
  let ranges = [...initial];
  let scannedOld: SourceRange[] = [];
  let scannedNew: SourceRange[] = [];
  for (;;) {
    const frontier = unscannedRanges(ranges, scannedNew);
    if (!frontier.length) return ranges;
    const newUnits = affectedUnits(after.doc, tree, frontier);
    scannedNew = mergeRanges([...scannedNew, ...frontier, ...newUnits], after.doc.length);
    ranges = mergeRanges([...ranges, ...newUnits], after.doc.length);
    const oldQueries = mergeRanges(
      newUnits.map((range) => mapRange(range, inverse)),
      before.doc.length,
    );
    const oldFrontier = unscannedRanges(oldQueries, scannedOld);
    if (!oldFrontier.length) continue;
    const oldUnits = affectedUnits(before.doc, previous.tree, oldFrontier);
    scannedOld = mergeRanges([...scannedOld, ...oldFrontier, ...oldUnits], before.doc.length);
    ranges = mergeRanges(
      [...ranges, ...oldUnits.map((range) => mapRange(range, transaction.changes))],
      after.doc.length,
    );
  }
}

function selectionRanges(selection: EditorSelection): SourceRange[] {
  return selection.ranges.map(({ from, to }) => ({ from, to }));
}

/** Query coverage only; never ask the parser to do work in a transaction. */
/** Background parses often append a suffix; reused root children bound the work. */
function changedTreeRange(before: Tree, after: Tree, length: number): SourceRange {
  let first = 0;
  while (
    first < before.children.length &&
    first < after.children.length &&
    before.children[first] === after.children[first] &&
    before.positions[first] === after.positions[first]
  )
    first++;
  let lastBefore = before.children.length - 1;
  let lastAfter = after.children.length - 1;
  while (
    lastBefore >= first &&
    lastAfter >= first &&
    before.children[lastBefore] === after.children[lastAfter] &&
    before.positions[lastBefore] === after.positions[lastAfter]
  ) {
    lastBefore--;
    lastAfter--;
  }
  const from = Math.min(
    before.positions[first] ?? before.length,
    after.positions[first] ?? after.length,
    length,
  );
  return {
    from,
    to: Math.min(
      length,
      Math.max(
        lastBefore < first
          ? from
          : before.positions[lastBefore] + before.children[lastBefore].length,
        lastAfter < first ? from : after.positions[lastAfter] + after.children[lastAfter].length,
      ),
    ),
  };
}

function overlaps(from: number, to: number, range: SourceRange): boolean {
  return from < range.to && to > range.from;
}

/** Filters are local to dirty units, leaving the rest of each balanced set shared. */
function withoutRanges<T extends RangeValue>(
  set: RangeSet<T>,
  ranges: readonly SourceRange[],
): RangeSet<T> {
  let result = set;
  for (const range of ranges) {
    if (range.from === range.to) continue;
    result = result.update({
      filterFrom: range.from,
      filterTo: range.to,
      filter: (from, to) => !overlaps(from, to, range),
    });
  }
  return result;
}

function mapPayload(payload: Payload, changes: ChangeDesc): Payload {
  const range = (value: SourceRange): SourceRange => {
    const block = payload.type === 'block' && value === payload.value;
    const from = changes.mapPos(value.from, block ? -1 : 1);
    return { from, to: Math.max(from, changes.mapPos(value.to, block ? 1 : -1)) };
  };
  if (payload.type === 'hidden')
    return { type: 'hidden', value: { ...payload.value, ...range(payload.value) } };
  if (payload.type === 'style')
    return { type: 'style', value: { ...payload.value, ...range(payload.value) } };
  if (payload.type === 'inline')
    return { type: 'inline', value: { ...payload.value, ...range(payload.value) } };
  return {
    type: 'block',
    value: {
      ...payload.value,
      ...range(payload.value),
      ...(payload.value.table
        ? {
            table: {
              ...payload.value.table,
              rows: payload.value.table.rows.map((row) => ({
                ...row,
                ...range(row),
                cells: row.cells.map((cell) => ({
                  ...cell,
                  ...range(cell),
                  runs: cell.runs.map((run) => ({ ...run, ...range(run) })),
                })),
              })),
            },
          }
        : {}),
      lines: payload.value.lines.map((line) => ({
        ...line,
        ...range(line),
        ...(line.task ? { task: { ...line.task, ...range(line.task) } } : {}),
        runs: line.runs.map((run) => ({ ...run, ...range(run) })),
      })),
    },
  };
}

/** During IME only the few payloads touched inside their ranges need new offsets. */
function mapDecisionIndex(index: RangeSet<DecisionValue>, changes: ChangeDesc) {
  if (changes.empty) return index;
  let result = mapNonempty(index, changes);
  const touched = new Map<DecisionValue, { from: number; to: number }>();
  changes.iterChangedRanges((from, to) => {
    index.between(from, to, (start, end, value) => {
      if ((from > start && from < end) || (to > start && to < end) || (from <= start && to >= end))
        touched.set(value, { from: start, to: end });
    });
  });
  for (const [value, previous] of touched) {
    const mapped = mapPayload(value.absolute(previous.from, previous.to), changes);
    const from = Math.max(0, mapped.value.from);
    const to = Math.max(from, mapped.value.to);
    result = result.update({
      filterFrom: from,
      filterTo: to,
      filter: (_from, _to, candidate) => candidate !== value,
      add:
        to > from
          ? [DecisionValue.at({ ...mapped, value: { ...mapped.value, from, to } } as Payload)]
          : [],
    });
  }
  return result;
}

interface CachedPresentation {
  formatting: Readonly<FormattingOptions>;
  syntax: SyntaxOptions;
  typography: SmartPunctuationMode;
  doc: Text;
  selection: EditorSelection;
  parser: unknown;
  options: Required<LivePreviewOptions>;
  decorations: DecorationSet;
  layoutDecorations: DecorationSet;
  sourceHeadingDecorations: DecorationSet;
  paragraphIndentDecorations: DecorationSet;
  index: RangeSet<DecisionValue>;
}

const presentationTextBudget = 1_048_576;

export class PreviewState {
  private snapshot: RenderDecisions | undefined;
  private blockPresence: boolean | undefined;

  constructor(
    readonly decorations: DecorationSet,
    readonly sourceMode: boolean,
    readonly composing: boolean,
    readonly parsedTo: number,
    readonly tree: Tree,
    readonly index: RangeSet<DecisionValue>,
    readonly pending: readonly SourceRange[],
    readonly pendingSourceMode: boolean | undefined = undefined,
    readonly layoutDecorations: DecorationSet = decorations,
    readonly sourceHeadingDecorations: DecorationSet = Decoration.none,
    readonly presentationCache: readonly CachedPresentation[] = [],
    readonly paragraphIndentDecorations: DecorationSet = Decoration.none,
  ) {}

  get hasBlockWidgets(): boolean {
    if (this.blockPresence !== undefined) return this.blockPresence;
    for (const cursor = this.layoutDecorations.iter(); cursor.value; cursor.next())
      if (cursor.value.spec.block) return (this.blockPresence = true);
    return (this.blockPresence = false);
  }

  /** Diagnostic snapshot; normal input never enumerates the full decision set. */
  get decisions(): RenderDecisions {
    if (this.snapshot) return this.snapshot;
    const result = emptyDecisions();
    for (const cursor = this.index.iter(); cursor.value; cursor.next()) {
      const payload = cursor.value.absolute(cursor.from, cursor.to);
      if (payload.type === 'hidden') result.hiddenRanges.push(payload.value);
      else if (payload.type === 'style') result.styleMarks.push(payload.value);
      else if (payload.type === 'inline') result.inlineWidgets.push(payload.value);
      else result.blockWidgets.push(payload.value);
    }
    result.hiddenRanges.sort((a, b) => compareRanges(a, b) || a.kind.localeCompare(b.kind));
    result.styleMarks.sort((a, b) => compareRanges(a, b) || a.style.localeCompare(b.style));
    result.blockWidgets.sort(compareRanges);
    result.inlineWidgets.sort(compareRanges);
    this.snapshot = result;
    return result;
  }
}

function createPreviewState(state: EditorState): PreviewState {
  const options = state.facet(configuration);
  const tree = syntaxTree(state);
  const parsedTo = parsedThrough(state, tree);
  const decisions = renderDecisions(state.doc, tree, state.selection, {
    listNumbers: state.field(listNumberState).index,
    formatting: state.facet(formattingOptions),
    calloutsEnabled: state.facet(syntaxOptions).callouts,
    typography: state.facet(smartPunctuationMode),
    sourceMode: options.sourceMode,
    revealFocusedBlocks: options.revealFocusedBlocks,
    parsedTo,
    references: state.field(referenceState).index,
    footnotes: state.field(footnoteState).index,
    outline: state.field(outlineState).index,
    diagramsEnabled: state.field(diagramState).enabled,
  });
  return new PreviewState(
    Decoration.set(decorationsFor(decisions), true),
    options.sourceMode,
    false,
    parsedTo,
    tree,
    RangeSet.of(decisionRanges(decisions), true),
    [],
    undefined,
    Decoration.set(layoutDecorationsFor(state.doc, decisions), true),
    options.sourceMode
      ? Decoration.none
      : Decoration.set(
          headingDecorationsFor(state.doc, tree, parsedTo, [{ from: 0, to: state.doc.length }]),
          true,
        ),
    [],
    options.sourceMode || !state.facet(formattingOptions).firstLineIndent
      ? Decoration.none
      : Decoration.set(
          paragraphIndentPositions(
            state.doc,
            tree,
            [{ from: 0, to: state.doc.length }],
            parsedTo,
          ).map((position) => Decoration.line({ class: 'cm-md-paragraph-indent' }).range(position)),
        ),
  );
}

function updatePreviewState(previous: PreviewState, transaction: Transaction): PreviewState {
  const state = transaction.state;
  const tree = syntaxTree(state);
  const parsedTo = parsedThrough(state, tree);
  const options = state.facet(configuration);
  let sourceMode = previous.sourceMode;
  let pendingSourceMode = previous.pendingSourceMode;
  let composing = previous.composing;
  let reconcile = false;
  for (const effect of transaction.effects) {
    if (effect.is(setSourceMode)) pendingSourceMode = effect.value;
    else if (effect.is(setPreviewComposing)) composing = effect.value;
    else if (effect.is(reconcilePreview)) reconcile = true;
  }
  const configurationChanged =
    state.facet(configuration) !== transaction.startState.facet(configuration);
  if (configurationChanged) pendingSourceMode = options.sourceMode;
  if (!composing && pendingSourceMode !== undefined) {
    sourceMode = pendingSourceMode;
    pendingSourceMode = undefined;
  }
  const full =
    state.facet(formattingOptions) !== transaction.startState.facet(formattingOptions) ||
    state.facet(syntaxOptions) !== transaction.startState.facet(syntaxOptions) ||
    state.facet(smartPunctuationMode) !== transaction.startState.facet(smartPunctuationMode) ||
    sourceMode !== previous.sourceMode ||
    configurationChanged ||
    state.field(diagramState).enabled !== transaction.startState.field(diagramState).enabled;
  const treeChanged = tree !== previous.tree;
  if (
    !transaction.docChanged &&
    !transaction.selection &&
    !treeChanged &&
    !full &&
    composing === previous.composing &&
    pendingSourceMode === previous.pendingSourceMode &&
    !reconcile &&
    parsedTo === previous.parsedTo
  )
    return previous;

  if (
    !transaction.docChanged &&
    transaction.selection &&
    !treeChanged &&
    !full &&
    !composing &&
    !previous.composing &&
    pendingSourceMode === previous.pendingSourceMode &&
    !reconcile &&
    !previous.pending.length &&
    parsedTo === previous.parsedTo &&
    selectionPresentationUnchanged(
      state.doc,
      tree,
      transaction.startState.selection,
      state.selection,
      {
        ...options,
        sourceMode,
        parsedTo,
        references: state.field(referenceState).index,
        footnotes: state.field(footnoteState).index,
        outline: state.field(outlineState).index,
        diagramsEnabled: state.field(diagramState).enabled,
        typography: state.facet(smartPunctuationMode),
        calloutsEnabled: state.facet(syntaxOptions).callouts,
        formatting: state.facet(formattingOptions),
      },
    )
  )
    return previous;

  const parser = state.facet(language)?.parser;
  const keepPresentationCache =
    !sourceMode &&
    !composing &&
    !previous.composing &&
    !full &&
    !reconcile &&
    state.doc.length >= 4096 &&
    state.doc.length <= presentationTextBudget &&
    parser === transaction.startState.facet(language)?.parser &&
    isFixedMarkdownGrammar(parser);
  const cacheable = keepPresentationCache && parsedTo === state.doc.length;
  let presentationCache = keepPresentationCache ? previous.presentationCache : [];
  if (cacheable && (transaction.docChanged || treeChanged)) {
    const hit = presentationCache.find(
      (entry) =>
        entry.parser === parser &&
        entry.options === options &&
        entry.formatting === state.facet(formattingOptions) &&
        entry.syntax === state.facet(syntaxOptions) &&
        entry.typography === state.facet(smartPunctuationMode) &&
        entry.selection.eq(state.selection, true) &&
        entry.doc.eq(state.doc),
    );
    if (hit)
      return new PreviewState(
        hit.decorations,
        false,
        false,
        parsedTo,
        tree,
        hit.index,
        [],
        undefined,
        hit.layoutDecorations,
        hit.sourceHeadingDecorations,
        presentationCache,
        hit.paragraphIndentDecorations,
      );
  }

  const oldRanges: SourceRange[] = [];
  const newRanges: SourceRange[] = [];
  transaction.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    // Markdown boundaries depend on adjacent source as well as the replaced
    // characters. In particular, deleting a newline immediately before a fence
    // changes that fence even though a half-open changed range ends at its from.
    // These points seed complete old/new units; the resulting dirty region is
    // expanded structurally below, rather than limited to adjacent text lines.
    oldRanges.push({
      from: Math.max(0, fromA - 1),
      to: Math.min(transaction.startState.doc.length, toA + 1),
    });
    newRanges.push({
      from: Math.max(0, fromB - 1),
      to: Math.min(state.doc.length, toB + 1),
    });
  });
  if (transaction.docChanged || transaction.selection) {
    oldRanges.push(...selectionRanges(transaction.startState.selection));
    newRanges.push(...selectionRanges(state.selection));
  }
  const dirty: SourceRange[] = previous.pending.map((range) =>
    mapRange(range, transaction.changes),
  );
  const referenceUpdate = state.field(referenceState);
  const footnoteUpdate = state.field(footnoteState);
  const outlineUpdate = state.field(outlineState);
  const calloutUpdate = state.field(calloutState);
  const listUpdate = state.field(listNumberState);
  if (listUpdate !== transaction.startState.field(listNumberState))
    dirty.push(...affectedUnits(state.doc, tree, listUpdate.changedRanges));
  if (referenceUpdate !== transaction.startState.field(referenceState))
    dirty.push(...affectedUnits(state.doc, tree, referenceUpdate.changedUses));
  if (footnoteUpdate !== transaction.startState.field(footnoteState))
    dirty.push(...affectedUnits(state.doc, tree, footnoteUpdate.changedRanges));
  if (outlineUpdate !== transaction.startState.field(outlineState))
    dirty.push(...affectedUnits(state.doc, tree, outlineUpdate.changedRanges));
  if (calloutUpdate !== transaction.startState.field(calloutState))
    dirty.push(...affectedUnits(state.doc, tree, calloutUpdate.index.changedRanges));
  if (oldRanges.length)
    dirty.push(
      ...affectedUnits(transaction.startState.doc, previous.tree, oldRanges).map((range) =>
        mapRange(range, transaction.changes),
      ),
    );
  if (newRanges.length) dirty.push(...affectedUnits(state.doc, tree, newRanges));
  if (treeChanged && !transaction.docChanged) {
    const changed = changedTreeRange(previous.tree, tree, state.doc.length);
    dirty.push(...affectedUnits(state.doc, tree, [changed]));
  }
  const oldParsedTo = transaction.changes.mapPos(previous.parsedTo, -1);
  if (oldParsedTo !== parsedTo)
    dirty.push({ from: Math.min(oldParsedTo, parsedTo), to: state.doc.length });
  if (full) dirty.push({ from: 0, to: state.doc.length });
  let ranges = mergeRanges(dirty, state.doc.length);
  if (transaction.docChanged && !sourceMode)
    ranges = structuralChangeRanges(previous, transaction, tree, ranges);
  let decorations = mapNonempty(previous.decorations, transaction.changes);
  let layoutDecorations = mapNonempty(previous.layoutDecorations, transaction.changes);
  let sourceHeadingDecorations = previous.sourceHeadingDecorations.map(transaction.changes);
  let paragraphIndentDecorations = previous.paragraphIndentDecorations.map(transaction.changes);
  let index = mapDecisionIndex(previous.index, transaction.changes);

  if (sourceMode) {
    return new PreviewState(
      Decoration.none,
      true,
      composing,
      parsedTo,
      tree,
      RangeSet.empty,
      composing ? ranges : [],
      pendingSourceMode,
      Decoration.none,
    );
  }
  if (composing) {
    const add: Range<Decoration>[] = [];
    const added = new Set<string>();
    transaction.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
      decorations.between(fromB, toB, (from, to, value) => {
        if (value.spec.block || value.spec.class || state.doc.lineAt(from).to >= to) return;
        let present = false;
        layoutDecorations.between(from, to, (start, end, candidate) => {
          if (!candidate.spec.block && start === from && end === to) present = true;
        });
        const key = `${from}:${to}`;
        if (!present && !added.has(key)) {
          added.add(key);
          add.push(value.range(from, to));
        }
      });
    });
    if (add.length) layoutDecorations = layoutDecorations.update({ add, sort: true });
    return new PreviewState(
      decorations,
      sourceMode,
      true,
      parsedTo,
      tree,
      index,
      ranges,
      pendingSourceMode,
      layoutDecorations,
      sourceHeadingDecorations,
      [],
      paragraphIndentDecorations,
    );
  }

  // Expand mapped old units against the new tree as well. A deleted fence/list
  // boundary may change the complete new editing unit beyond the edited lines.
  if (ranges.length && !transaction.docChanged)
    ranges = mergeRanges([...ranges, ...affectedUnits(state.doc, tree, ranges)], state.doc.length);
  // A partial parse must never leave stale replacements in its uncertain suffix.
  if (parsedTo < state.doc.length)
    ranges = mergeRanges([...ranges, { from: parsedTo, to: state.doc.length }], state.doc.length);
  decorations = withoutRanges(decorations, ranges);
  layoutDecorations = withoutRanges(layoutDecorations, ranges);
  sourceHeadingDecorations = withoutHeadingLines(sourceHeadingDecorations, ranges);
  paragraphIndentDecorations = withoutHeadingLines(paragraphIndentDecorations, ranges);
  index = withoutRanges(index, ranges);
  if (ranges.length) {
    const decisions = renderDecisions(state.doc, tree, state.selection, {
      listNumbers: listUpdate.index,
      formatting: state.facet(formattingOptions),
      calloutsEnabled: state.facet(syntaxOptions).callouts,
      typography: state.facet(smartPunctuationMode),
      sourceMode: false,
      revealFocusedBlocks: options.revealFocusedBlocks,
      parsedTo,
      scanRanges: ranges,
      references: referenceUpdate.index,
      footnotes: footnoteUpdate.index,
      outline: outlineUpdate.index,
      diagramsEnabled: state.field(diagramState).enabled,
    });
    decorations = decorations.update({ add: decorationsFor(decisions), sort: true });
    layoutDecorations = layoutDecorations.update({
      add: layoutDecorationsFor(state.doc, decisions),
      sort: true,
    });
    index = index.update({ add: decisionRanges(decisions), sort: true });
    sourceHeadingDecorations = sourceHeadingDecorations.update({
      add: headingDecorationsFor(state.doc, tree, parsedTo, ranges),
      sort: true,
    });
    if (state.facet(formattingOptions).firstLineIndent)
      paragraphIndentDecorations = paragraphIndentDecorations.update({
        add: paragraphIndentPositions(state.doc, tree, ranges, parsedTo).map((position) =>
          Decoration.line({ class: 'cm-md-paragraph-indent' }).range(position),
        ),
        sort: true,
      });
  }
  if (cacheable && (transaction.docChanged || treeChanged)) {
    const entry: CachedPresentation = {
      formatting: state.facet(formattingOptions),
      syntax: state.facet(syntaxOptions),
      typography: state.facet(smartPunctuationMode),
      doc: state.doc,
      selection: state.selection,
      parser,
      options,
      decorations,
      layoutDecorations,
      sourceHeadingDecorations,
      paragraphIndentDecorations,
      index,
    };
    const entries = [entry];
    let retained = entry.doc.length;
    for (const previousEntry of presentationCache) {
      if (entries.length === 2) break;
      if (
        previousEntry.parser === entry.parser &&
        previousEntry.options === entry.options &&
        previousEntry.formatting === entry.formatting &&
        previousEntry.syntax === entry.syntax &&
        previousEntry.typography === entry.typography &&
        previousEntry.selection.eq(entry.selection, true) &&
        previousEntry.doc.eq(entry.doc)
      )
        continue;
      if (retained + previousEntry.doc.length > presentationTextBudget) continue;
      entries.push(previousEntry);
      retained += previousEntry.doc.length;
    }
    presentationCache = entries;
  }
  return new PreviewState(
    decorations,
    false,
    false,
    parsedTo,
    tree,
    index,
    [],
    undefined,
    layoutDecorations,
    sourceHeadingDecorations,
    presentationCache,
    paragraphIndentDecorations,
  );
}

export const previewState = StateField.define<PreviewState>({
  create: createPreviewState,
  update: updatePreviewState,
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.layoutDecorations),
    EditorView.decorations.from(field, (value) => value.sourceHeadingDecorations),
    EditorView.decorations.from(field, (value) => value.paragraphIndentDecorations),
  ],
});

/** Project complete semantic ranges without indirect block/cross-line replaces. */
export function inlineDecorationsForView(
  state: EditorState,
  visible: readonly SourceRange[],
): DecorationSet {
  const complete = state.field(previewState).decorations;
  const seen = new Set<string>();
  const direct = new Set<string>();
  for (const range of visible)
    state.field(previewState).layoutDecorations.between(range.from, range.to, (from, to, value) => {
      if (!value.spec.block) direct.add(`${from}:${to}:${value.spec.class ?? ''}`);
    });
  const ranges: Range<Decoration>[] = [];
  for (const range of visible) {
    complete.between(range.from, range.to, (from, to, value) => {
      const key = `${from}:${to}:${value.spec.class ?? ''}`;
      if (
        value.spec.block ||
        direct.has(key) ||
        (!value.spec.class && state.doc.lineAt(from).to < to) ||
        seen.has(key)
      )
        return;
      seen.add(key);
      ranges.push(value.range(from, to));
    });
  }
  return Decoration.set(ranges, true);
}

const visibleInlinePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = inlineDecorationsForView(view.state, view.visibleRanges);
    }

    update(update: ViewUpdate) {
      if (
        update.viewportChanged ||
        update.docChanged ||
        update.startState.field(previewState).decorations !==
          update.state.field(previewState).decorations
      )
        this.decorations = inlineDecorationsForView(update.state, update.view.visibleRanges);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

function crossedBlock(state: EditorState, from: number, to: number, forward: boolean) {
  const index = state.field(previewState).index;
  let found: SourceRange | undefined;
  index.between(Math.min(from, to), Math.max(from, to), (start, end, value) => {
    if (value.payload.type !== 'block') return;
    if (forward ? end <= from || start > to : start >= from || end < to) return;
    if (!found || (forward ? start < found.from : end > found.to)) found = { from: start, to: end };
  });
  return found;
}

function enterBlock(forward: boolean, vertical = false, deleting = false) {
  return (view: EditorView): boolean => {
    const preview = view.state.field(previewState);
    if (
      view.compositionStarted ||
      preview.composing ||
      preview.sourceMode ||
      !preview.layoutDecorations.size
    )
      return false;
    if (!preview.hasBlockWidgets) return false;
    if (view.state.selection.ranges.some((range) => !range.empty)) return false;
    const characterForward =
      forward === (view.textDirectionAt(view.state.selection.main.head) === Direction.LTR);
    let entered = false;
    const ranges = view.state.selection.ranges.map((range) => {
      const moved = deleting
        ? EditorSelection.cursor(
            Math.max(0, Math.min(view.state.doc.length, range.head + (forward ? 1 : -1))),
          )
        : vertical
          ? view.moveVertically(range, forward)
          : view.moveByChar(range, characterForward);
      const sourceForward = moved.head > range.head;
      const block = crossedBlock(view.state, range.head, moved.head, sourceForward);
      if (!block) return deleting ? range : moved;
      entered = true;
      return EditorSelection.cursor(sourceForward ? block.from : block.to, sourceForward ? 1 : -1);
    });
    if (!entered) return false;
    view.dispatch({
      selection: EditorSelection.create(ranges, view.state.selection.mainIndex),
      scrollIntoView: true,
      userEvent: 'select',
    });
    return true;
  };
}

interface ScrollAnchor {
  position: number;
  kind: 'text' | 'block';
  offset: number;
  scrollTop: number;
}

export class PreviewView {
  private destroyed = false;
  private contextDispose: (() => void) | undefined;
  private endedComposition = false;
  private reconcileTimer: ReturnType<typeof setTimeout> | undefined;
  private reconcileGeneration = 0;
  private anchor: ScrollAnchor | undefined;
  private layoutTarget: ScrollAnchor | undefined;
  private modeAnchor: ReturnType<typeof captureLayoutAnchor> | undefined;
  private scrollGesture = () => this.userScroll();
  private keyGesture = (event: KeyboardEvent) => {
    // Modifiers and the mode command do not choose a new logical viewport.
    // Recapturing a different wrapped glyph on each toggle accumulates drift.
    if (
      ['Control', 'Meta', 'Shift', 'Alt'].includes(event.key) ||
      ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === '/')
    )
      return;
    this.releaseLayoutTarget();
  };
  private anchorGeneration = 0;
  private correcting = false;
  private correctionTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly anchorMeasureKey = {};
  private readonly correctionMeasureKey = {};

  constructor(private readonly view: EditorView) {
    // Release the old control target before keymaps run. An event observer runs
    // after keymaps and would discard a new target set by the same shortcut.
    view.scrollDOM.addEventListener('keydown', this.keyGesture, { capture: true, passive: true });
    for (const type of ['pointerdown', 'wheel', 'touchmove'])
      view.scrollDOM.addEventListener(type, this.scrollGesture, {
        capture: true,
        passive: true,
      });
    this.captureAnchor();
    // CM attaches EditContext after view plugins have been constructed.
    queueMicrotask(() => {
      const context = (view.contentDOM as HTMLElement & { editContext?: EventTarget }).editContext;
      if (!context || this.destroyed) return;
      const start = () => this.compositionStart();
      const end = () => this.compositionEnd();
      context.addEventListener('compositionstart', start);
      context.addEventListener('compositionend', end);
      this.contextDispose = () => {
        context.removeEventListener('compositionstart', start);
        context.removeEventListener('compositionend', end);
      };
    });
    // EditorState survives tab/view replacement, but a native composition does
    // not belong to the new DOM. Reconcile the saved frozen state asynchronously.
    if (view.state.field(previewState).composing) {
      this.endedComposition = true;
      this.scheduleReconcile();
    }
  }

  update(update: ViewUpdate): void {
    if (update.docChanged || update.selectionSet) this.modeAnchor = undefined;
    let explicitAnchor = false;
    for (const transaction of update.transactions) {
      if (this.anchor && transaction.docChanged)
        this.anchor = {
          ...this.anchor,
          position: transaction.changes.mapPos(this.anchor.position, 1),
        };
      if (this.layoutTarget && transaction.docChanged)
        this.layoutTarget = {
          ...this.layoutTarget,
          position: transaction.changes.mapPos(this.layoutTarget.position, 1),
        };
      for (const effect of transaction.effects)
        if (
          effect.is(setLayoutAnchor) &&
          !transaction.docChanged &&
          effect.value.doc === transaction.startState.doc
        ) {
          if (effect !== this.modeAnchor?.[0]) this.modeAnchor = undefined;
          const { position, kind, offset, scrollTop } = effect.value;
          this.anchor = { position, kind, offset, scrollTop };
          this.layoutTarget = { position, kind, offset, scrollTop };
          explicitAnchor = true;
        }
    }
    if (this.endedComposition && update.docChanged) this.scheduleReconcile();
    if (update.transactions.some((transaction) => transaction.scrollIntoView))
      this.dropLayoutTarget();
    const previous = update.startState.field(previewState);
    const current = update.state.field(previewState);
    if (
      ((previous.decorations !== current.decorations &&
        (update.docChanged ||
          update.selectionSet ||
          previous.composing !== current.composing ||
          update.startState.facet(configuration) !== update.state.facet(configuration) ||
          update.startState.facet(smartPunctuationMode) !==
            update.state.facet(smartPunctuationMode))) ||
        previous.paragraphIndentDecorations !== current.paragraphIndentDecorations ||
        explicitAnchor ||
        // Deferred inline previews can rewrap a glyph without changing the
        // paragraph height. Recheck the active control anchor in that case.
        (!!this.layoutTarget &&
          (update.geometryChanged ||
            update.viewportChanged ||
            previous.decorations !== current.decorations)) ||
        update.startState.facet(formattingOptions) !== update.state.facet(formattingOptions) ||
        update.transactions.some((transaction) =>
          transaction.effects.some(
            (effect) =>
              effect.is(mathLayoutChanged) ||
              effect.is(diagramLayoutChanged) ||
              effect.is(imageLayoutChanged),
          ),
        ) ||
        previous.sourceMode !== current.sourceMode ||
        update.docChanged) &&
      !current.composing
    ) {
      if (update.transactions.some((transaction) => transaction.scrollIntoView))
        this.cancelCorrection();
      else this.correctAnchor();
    } else if (update.geometryChanged && !this.correcting) this.captureAnchor();
  }

  compositionStart(): void {
    this.releaseLayoutTarget();
    this.endedComposition = false;
    this.cancelReconcile();
    if (!this.view.state.field(previewState).composing)
      this.view.dispatch({ effects: setPreviewComposing.of(true) });
  }

  compositionEnd(): void {
    this.endedComposition = true;
    this.scheduleReconcile();
  }

  private cancelReconcile(): void {
    this.reconcileGeneration++;
    if (this.reconcileTimer !== undefined) clearTimeout(this.reconcileTimer);
    this.reconcileTimer = undefined;
  }

  private scheduleReconcile(): void {
    this.cancelReconcile();
    const generation = this.reconcileGeneration;
    let retries = 0;
    const finish = () => {
      this.reconcileTimer = undefined;
      if (this.destroyed || generation !== this.reconcileGeneration || !this.endedComposition)
        return;
      // The next task runs after native final-input microtasks. A resumed
      // composition is left alone until its own end event arrives.
      if (this.view.compositionStarted || this.view.composing) {
        // Some adapters clear the public flags well after compositionend. Keep
        // this end generation observable with capped backoff, never force layout
        // changes while the flags remain true or require another key to recover.
        const delay = retries++ < 8 ? 16 : Math.min(250, 16 * 2 ** Math.min(4, retries - 8));
        this.reconcileTimer = setTimeout(finish, delay);
        return;
      }
      this.endedComposition = false;
      this.view.dispatch({
        effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)],
      });
    };
    this.reconcileTimer = setTimeout(finish, 0);
  }

  private cancelCorrection(): void {
    this.anchorGeneration++;
    if (this.correctionTimer !== undefined) clearTimeout(this.correctionTimer);
    this.correctionTimer = undefined;
    this.correcting = false;
    this.layoutTarget = undefined;
    this.modeAnchor = undefined;
    this.anchor = undefined;
    this.captureAnchor();
  }

  userScroll(): void {
    this.cancelCorrection();
  }

  layoutScroll(): void {
    // CM adjusts scrollTop as its height map changes. That is not a new user
    // gesture and must not replace an anchor we are still restoring.
    if (!this.correcting) {
      if (this.layoutTarget) this.correctAnchor();
      else this.captureAnchor();
    }
  }

  releaseLayoutTarget(): void {
    this.modeAnchor = undefined;
    if (!this.layoutTarget) return;
    const captured = captureLayoutAnchor(this.view)[0]?.value;
    if (captured) {
      const { position, kind, offset, scrollTop } = captured;
      this.anchor = { position, kind, offset, scrollTop };
    }
    this.dropLayoutTarget();
  }

  private dropLayoutTarget(): void {
    this.modeAnchor = undefined;
    if (!this.layoutTarget) return;
    this.layoutTarget = undefined;
    this.anchorGeneration++;
    if (this.correctionTimer !== undefined) clearTimeout(this.correctionTimer);
    this.correctionTimer = undefined;
    this.correcting = false;
  }

  captureModeAnchor(): ReturnType<typeof captureLayoutAnchor> {
    return (this.modeAnchor ??= captureLayoutAnchor(this.view));
  }

  private captureAnchor(): void {
    this.view.requestMeasure({
      key: this.anchorMeasureKey,
      read: (view) => {
        // An explicit control anchor is the source of truth until a user gesture
        // releases it. A second glyph scan after a corrective scroll would read
        // between the new scroll offset and CM's next viewport measurement.
        if (this.destroyed || this.correcting || this.layoutTarget) return;
        const scrollTop = view.scrollDOM.scrollTop;
        // At the document origin no preceding content can move the viewport.
        // Leave CM's origin behavior intact and resume exact glyph anchoring as
        // soon as scrolling exposes a position inside the document.
        if (scrollTop === 0) {
          this.anchor = undefined;
          return;
        }
        const rect = view.scrollDOM.getBoundingClientRect();
        const viewportTop = rect.top + view.scrollDOM.clientTop;
        const visibleTop = view.lineBlockAtHeight(Math.max(0, viewportTop - view.documentTop));
        // During a long jump the height map can lead the rendered viewport.
        // Wait for the matching DOM before asking CM to resolve a glyph.
        if (visibleTop.from < view.viewport.from || visibleTop.from >= view.viewport.to) return;
        const content = view.contentDOM.getBoundingClientRect();
        const position = view.posAtCoords(
          {
            x: Math.max(rect.left + view.scrollDOM.clientLeft + 1, content.left + 1),
            y: viewportTop + Math.min(4, view.scrollDOM.clientHeight / 2),
          },
          false,
        );
        const coordinates = position === null ? null : view.coordsAtPos(position, 1);
        if (position !== null && coordinates) {
          this.anchor = {
            position,
            kind: 'text',
            offset: coordinates.top - viewportTop,
            scrollTop,
          };
          return;
        }
        const documentTop = view.documentTop;
        const block = view.lineBlockAtHeight(Math.max(0, viewportTop - documentTop));
        this.anchor = {
          position: block.from,
          kind: 'block',
          offset: block.top + documentTop - viewportTop,
          scrollTop,
        };
      },
    });
  }

  private correctAnchor(): void {
    // Geometry updates are emitted inside CM's measurement loop. Keep the
    // existing request (which reads the latest mapped target) instead of
    // restarting it on every intermediate viewport and preventing settlement.
    if (this.correcting) return;
    const anchor = this.layoutTarget ?? this.anchor;
    if (!anchor) {
      this.captureAnchor();
      return;
    }
    const generation = ++this.anchorGeneration;
    if (this.correctionTimer !== undefined) clearTimeout(this.correctionTimer);
    this.correctionTimer = undefined;
    this.correcting = true;
    let attempts = 0;
    const composing = () =>
      this.view.composing ||
      this.view.compositionStarted ||
      this.view.state.field(previewState).composing;
    const request = () => {
      if (this.destroyed || generation !== this.anchorGeneration) return;
      this.view.requestMeasure({
        key: this.correctionMeasureKey,
        read: (view) => {
          if (this.destroyed || generation !== this.anchorGeneration || composing()) return null;
          // More transactions may have mapped the source position before this
          // measure runs, even when they did not change the decoration set.
          const latestAnchor = this.layoutTarget ?? this.anchor;
          if (!latestAnchor) return null;
          const scrollTop = view.scrollDOM.scrollTop;
          const position = Math.min(latestAnchor.position, view.state.doc.length);
          const viewportTop = view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.clientTop;
          const coordinates = latestAnchor.kind === 'text' ? view.coordsAtPos(position, 1) : null;
          const top = coordinates?.top ?? view.lineBlockAt(position).top + view.documentTop;
          const offset = top - viewportTop;
          return {
            position,
            scrollTop,
            delta: (offset - latestAnchor.offset) / view.scaleY,
            exact: latestAnchor.kind === 'block' || coordinates !== null,
          };
        },
        write: (measurement, view) => {
          if (this.destroyed || generation !== this.anchorGeneration) return;
          if (composing()) {
            this.correcting = false;
            return;
          }
          if (measurement && !measurement.exact && ++attempts < 8) {
            // A height-map block start does not locate a wrapped source glyph.
            // Ask CM to draw the actual position, then restore its exact offset.
            // Dispatch outside the measure write phase and cancel on gestures.
            this.correctionTimer = setTimeout(() => {
              this.correctionTimer = undefined;
              if (this.destroyed || generation !== this.anchorGeneration) return;
              if (composing()) {
                this.correcting = false;
                return;
              }
              view.dispatch({
                effects: EditorView.scrollIntoView(measurement.position, {
                  y: 'start',
                  yMargin: 0,
                }),
              });
              request();
            }, 0);
            return;
          }
          if (measurement) view.scrollDOM.scrollTop = measurement.scrollTop + measurement.delta;
          if (
            !measurement ||
            (measurement.exact && Math.abs(measurement.delta) <= 0.5) ||
            ++attempts >= 8
          ) {
            this.correcting = false;
            this.captureAnchor();
          } else {
            // The first approximate scroll can bring a virtualized text position
            // back into the DOM. Measure it on the next frame before re-anchoring.
            this.correctionTimer = setTimeout(() => {
              this.correctionTimer = undefined;
              request();
            }, 0);
          }
        },
      });
    };
    request();
  }

  destroy(): void {
    this.contextDispose?.();
    this.view.scrollDOM.removeEventListener('keydown', this.keyGesture, { capture: true });
    for (const type of ['pointerdown', 'wheel', 'touchmove'])
      this.view.scrollDOM.removeEventListener(type, this.scrollGesture, { capture: true });
    this.destroyed = true;
    this.cancelReconcile();
    this.anchorGeneration++;
    if (this.correctionTimer !== undefined) clearTimeout(this.correctionTimer);
    this.correctionTimer = undefined;
    this.anchor = undefined;
    this.modeAnchor = undefined;
  }
}

const previewView = ViewPlugin.fromClass(PreviewView, {
  eventObservers: {
    compositionstart() {
      this.compositionStart();
    },
    compositionend() {
      this.compositionEnd();
    },
    wheel() {
      this.userScroll();
    },
    touchmove() {
      this.userScroll();
    },
    scroll() {
      this.layoutScroll();
    },
    pointerdown() {
      this.userScroll();
    },
  },
});

export function capturePreviewModeAnchor(view: EditorView) {
  return view.plugin(previewView)?.captureModeAnchor() ?? captureLayoutAnchor(view);
}

export function livePreview(options: LivePreviewOptions = {}): Extension {
  return [
    configuration.of(options),
    imageDocumentState,
    referenceState,
    footnoteState,
    calloutState,
    listNumberState,
    outlineState,
    mathState,
    diagramState,
    completeOutline((view) => view.state.field(previewState).composing),
    footnoteNavigation((view) => view.state.field(previewState).composing),
    linkNavigation((view) => view.state.field(previewState).composing),
    previewState,
    previewView,
    mathRendering((view) => view.state.field(previewState).composing),
    diagramRendering((view) => view.state.field(previewState).composing),
    visibleInlinePreview,
    imageRendering((view) => view.state.field(previewState).composing),
    keyboardGeometry(
      (update) =>
        update.startState.field(previewState).composing ||
        update.state.field(previewState).composing,
    ),
    blockPointerSelection,
    Prec.highest(
      keymap.of([
        { key: 'ArrowRight', run: enterBlock(true) },
        { key: 'ArrowLeft', run: enterBlock(false) },
        { key: 'ArrowDown', run: enterBlock(true, true) },
        { key: 'ArrowUp', run: enterBlock(false, true) },
        { key: 'Delete', run: enterBlock(true, false, true) },
        { key: 'Backspace', run: enterBlock(false, false, true) },
      ]),
    ),
  ];
}
