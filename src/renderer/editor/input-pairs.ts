import {
  EditorSelection,
  StateEffect,
  StateField,
  type ChangeDesc,
  type EditorState,
  type TransactionSpec,
} from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { inputOptions } from './input-options';
import { escapedAt, proseAt, fencePrefixAt } from './input-context';
import { smartQuoteForInput } from './smart-input';

interface Pair {
  from: number;
  open: string;
  closeFrom: number;
  close: string;
  blockPrefix?: string;
}
const mapPair = (pair: Pair, changes: ChangeDesc): Pair => ({
  ...pair,
  from: changes.mapPos(pair.from, 1),
  closeFrom: changes.mapPos(pair.closeFrom, 1),
});
const addPairs = StateEffect.define<readonly Pair[]>({
  map: (pairs, changes) => pairs.map((pair) => mapPair(pair, changes)),
});
const removePairs = StateEffect.define<readonly Pair[]>();
export const automaticPairs = StateField.define<readonly Pair[]>({
  create: () => [],
  update(previous, transaction) {
    if (!previous.length && !transaction.effects.some((effect) => effect.is(addPairs)))
      return previous;
    const removed = new Set(
      transaction.effects.flatMap((effect) => (effect.is(removePairs) ? effect.value : [])),
    );
    if (
      !transaction.docChanged &&
      !transaction.effects.some((effect) => effect.is(addPairs) || effect.is(removePairs))
    )
      return previous;
    const pairs = previous
      .filter((pair) => {
        if (removed.has(pair)) return false;
        let touched = false;
        transaction.changes.iterChangedRanges((from, to) => {
          if (
            to > from &&
            ((from < pair.from + pair.open.length && to > pair.from) ||
              (from < pair.closeFrom + pair.close.length && to > pair.closeFrom))
          )
            touched = true;
        });
        return !touched;
      })
      .map((pair) => mapPair(pair, transaction.changes));
    for (const effect of transaction.effects) if (effect.is(addPairs)) pairs.push(...effect.value);
    return pairs
      .filter(
        (pair) =>
          pair.from >= 0 &&
          pair.from + pair.open.length <= pair.closeFrom &&
          pair.closeFrom + pair.close.length <= transaction.newDoc.length &&
          transaction.newDoc.sliceString(pair.from, pair.from + pair.open.length) === pair.open &&
          transaction.newDoc.sliceString(pair.closeFrom, pair.closeFrom + pair.close.length) ===
            pair.close,
      )
      .slice(-256);
  },
});
const brackets: Readonly<Record<string, string>> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '"': '"',
  "'": "'",
};
const markdown = new Set(['*', '_', '~', '`', '$']);
const pairCharacters = new Set([...Object.keys(brackets), ...Object.values(brackets), ...markdown]);
interface Plan {
  from: number;
  to: number;
  insert: string;
  anchor: number;
  head: number;
  added?: Pair;
  removed?: Pair;
}
/** Pure transaction plan; the DOM input handler owns composition/editable checks. */
export function pairedInputTransaction(state: EditorState, text: string): TransactionSpec | false {
  if (state.readOnly || text.length !== 1 || !pairCharacters.has(text)) return false;
  const options = state.field(inputOptions),
    pairs = state.field(automaticPairs);
  let automatic = false;
  const plans = state.selection.ranges.map((range): Plan => {
    const quote = smartQuoteForInput(state, range.from, text);
    const replacement = quote ?? text;
    automatic ||= replacement !== text;
    const plain = {
      from: range.from,
      to: range.to,
      insert: replacement,
      anchor: range.from + 1,
      head: range.from + 1,
    };
    const marker = markdown.has(text),
      enabled = marker ? options.markdownPairs : options.bracketPairs;
    if (!enabled || escapedAt(state, range.from)) return plain;
    const pair = range.empty
      ? pairs.find(
          (pair) =>
            range.from >= pair.closeFrom &&
            range.from < pair.closeFrom + pair.close.length &&
            (pair.close[range.from - pair.closeFrom] === text ||
              (text === '"' && pair.close === '”') ||
              (text === "'" && pair.close === '’')),
        )
      : undefined;
    if (pair) {
      automatic = true;
      if (
        marker &&
        pair.open === pair.close &&
        pair.open.length < 3 &&
        pair.open.split('').every((character) => character === text) &&
        range.from === pair.from + pair.open.length &&
        range.from === pair.closeFrom
      ) {
        const open = pair.open + text,
          close = pair.close + text;
        const prefix =
          open.length === 3 && (text === '`' || text === '~')
            ? fencePrefixAt(state, pair.from)
            : undefined;
        const middle = prefix === undefined ? '' : '\n' + prefix + '\n' + prefix;
        return {
          from: pair.from,
          to: pair.closeFrom + pair.close.length,
          insert: open + middle + close,
          anchor: pair.from + open.length,
          head: pair.from + open.length,
          added: {
            from: pair.from,
            open,
            closeFrom: pair.from + open.length + middle.length,
            close,
            ...(prefix === undefined ? {} : { blockPrefix: prefix }),
          },
          removed: pair,
        };
      }
      return {
        from: range.from,
        to: range.from,
        insert: '',
        anchor: range.from + 1,
        head: range.from + 1,
        ...(range.from + 1 === pair.closeFrom + pair.close.length ? { removed: pair } : {}),
      };
    }
    const open = quote && !range.empty ? (text === '"' ? '“' : '‘') : replacement;
    const close = marker
      ? text
      : quote
        ? text === '"'
          ? '”'
          : '’'
        : Object.hasOwn(brackets, text)
          ? brackets[text]
          : undefined;
    if (!close || (marker && (!proseAt(state, range.from) || !proseAt(state, range.to))))
      return plain;
    if (range.empty && (open === '”' || open === '’')) return plain;
    const before =
        Array.from(state.doc.sliceString(Math.max(0, range.from - 2), range.from)).at(-1) ?? '',
      after = state.doc.sliceString(range.to, Math.min(state.doc.length, range.to + 1));
    if (
      range.empty &&
      ((after && !/[\s)\]}:;,.!?]/u.test(after)) ||
        ((marker || text === "'" || text === '"') && /[\p{L}\p{N}_]/u.test(before)))
    )
      return plain;
    const selected = state.doc.sliceString(range.from, range.to);
    if (marker && selected.includes('\n')) return plain;
    automatic = true;
    const start = range.from + open.length,
      end = start + selected.length;
    return {
      from: range.from,
      to: range.to,
      insert: open + selected + close,
      anchor: range.anchor <= range.head ? start : end,
      head: range.anchor <= range.head ? end : start,
      added: { from: range.from, open, closeFrom: end, close },
    };
  });
  if (!automatic) return false;
  // Promoting delimiters edits outside the cursor itself. Do not absorb a neighbor's input.
  if (
    plans.some(
      (plan, index) =>
        plan.to > plan.from &&
        ((index > 0 && state.selection.ranges[index - 1]!.to >= plan.from) ||
          (index + 1 < plans.length && state.selection.ranges[index + 1]!.from <= plan.to)),
    )
  )
    return false;
  let index = 0;
  const changes = state.changeByRange(() => {
    const plan = plans[index++]!;
    return {
      changes: { from: plan.from, to: plan.to, insert: plan.insert },
      range: EditorSelection.range(plan.anchor, plan.head),
      effects: [
        ...(plan.added ? [addPairs.of([plan.added])] : []),
        ...(plan.removed ? [removePairs.of([plan.removed])] : []),
      ],
    };
  });
  return {
    ...changes,
    userEvent: changes.changes.empty ? 'select.pair' : 'input.pair',
    scrollIntoView: true,
    ...(changes.changes.empty ? {} : { annotations: isolateHistory.of('full') }),
  };
}

/** Enter on a generated fence header moves into its existing empty body without adding a line. */
export function enterPairedBlockTransaction(state: EditorState): TransactionSpec | false {
  if (state.readOnly || !state.field(inputOptions, false)?.markdownPairs) return false;
  const pairs = state.field(automaticPairs, false) ?? [];
  const positions: number[] = [];
  for (const range of state.selection.ranges) {
    if (!range.empty) return false;
    const pair = pairs.find(
      (pair) =>
        pair.blockPrefix !== undefined &&
        range.head >= pair.from + pair.open.length &&
        range.head === state.doc.lineAt(pair.from).to,
    );
    if (!pair || fencePrefixAt(state, pair.from) === undefined) return false;
    const first = state.doc.lineAt(pair.from).number,
      last = state.doc.lineAt(pair.closeFrom).number;
    if (last !== first + 2) return false;
    const body = state.doc.line(first + 1);
    if (body.text !== pair.blockPrefix) return false;
    positions.push(body.to);
  }
  return {
    selection: EditorSelection.create(
      positions.map((position) => EditorSelection.cursor(position)),
      state.selection.mainIndex,
    ),
    userEvent: 'select.code-body',
    scrollIntoView: true,
  };
}

export function deleteEmptyPairTransaction(state: EditorState): TransactionSpec | false {
  if (state.readOnly) return false;
  const options = state.field(inputOptions),
    pairs = state.field(automaticPairs);
  const targets = state.selection.ranges.map((range) =>
    range.empty
      ? pairs.find(
          (pair) =>
            pair.from + pair.open.length === range.from &&
            pair.closeFrom === range.from &&
            (markdown.has(pair.open[0]!) ? options.markdownPairs : options.bracketPairs),
        )
      : undefined,
  );
  if (targets.some((pair) => !pair)) return false;
  let index = 0;
  const changes = state.changeByRange(() => {
    const pair = targets[index++]!;
    return {
      changes: { from: pair.from, to: pair.closeFrom + pair.close.length },
      range: EditorSelection.cursor(pair.from),
      effects: removePairs.of([pair]),
    };
  });
  return {
    ...changes,
    scrollIntoView: true,
    userEvent: 'delete.pair',
    annotations: isolateHistory.of('full'),
  };
}
