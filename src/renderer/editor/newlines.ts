import { Facet, MapMode, RangeSet, RangeValue, StateEffect, StateField } from '@codemirror/state';
import type { EditorState, Extension } from '@codemirror/state';
import { invertedEffects } from '@codemirror/commands';
import type { LineEnding, NewlineEntry } from '../../shared/contracts';

/** A one-character range follows the LF it describes, including boundary edits. */
class NewlineStyle extends RangeValue {
  override startSide = 1;
  override endSide = -1;

  constructor(readonly ending: LineEnding) {
    super();
  }

  override eq(other: RangeValue): boolean {
    return other instanceof NewlineStyle && this.ending === other.ending;
  }
}

const initialNewlines = Facet.define<NewlineEntry[], NewlineEntry[]>({
  combine: (values) => values[0] ?? [],
});

export const setDefaultEnding = StateEffect.define<LineEnding>();
export const defaultEnding = StateField.define<LineEnding>({
  create: () => 'LF',
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setDefaultEnding)) value = effect.value;
    return value;
  },
});

// History maps these offsets when it merges or rebases inverse transactions.
export const restoreNewlines = StateEffect.define<NewlineEntry[]>({
  map: (entries, changes) =>
    entries.flatMap((entry) => {
      // A newline inserted and then removed in the same history group must not
      // leave a phantom marker, or overwrite an adjacent original newline.
      const offset = changes.mapPos(entry.offset, 1, MapMode.TrackAfter);
      return offset === null ? [] : [{ ...entry, offset }];
    }),
});

export const newlineField = StateField.define<RangeSet<NewlineStyle>>({
  create(state) {
    return RangeSet.of(
      state
        .facet(initialNewlines)
        .map((entry) => new NewlineStyle(entry.ending).range(entry.offset, entry.offset + 1)),
      true,
    );
  },
  update(previous, transaction) {
    let next = previous;
    // RangeSet maps replaced spans onto the replacement. Explicitly remove
    // newline characters that were deleted so their old style cannot survive.
    transaction.changes.iterChangedRanges((from, to) => {
      if (from === to) return;
      next = next.update({
        filterFrom: from,
        filterTo: to,
        filter: (offset) => offset < from || offset >= to,
      });
    });
    next = next.map(transaction.changes);
    if (transaction.docChanged) {
      const inserted: ReturnType<NewlineStyle['range']>[] = [];
      transaction.changes.iterChanges((_fromA, _toA, fromB, _toB, text) => {
        let offset = fromB;
        for (let line = 1; line < text.lines; line += 1) {
          offset += text.line(line).length;
          inserted.push(
            new NewlineStyle(transaction.startState.field(defaultEnding)).range(offset, offset + 1),
          );
          offset += 1;
        }
      });
      if (inserted.length) next = next.update({ add: inserted, sort: true });
    }
    for (const effect of transaction.effects) {
      if (!effect.is(restoreNewlines) || !effect.value.length) continue;
      const valid = effect.value.filter(
        (entry) =>
          entry.offset < transaction.newDoc.length &&
          transaction.newDoc.sliceString(entry.offset, entry.offset + 1) === '\n',
      );
      const entries = new Map(valid.map((entry) => [entry.offset, entry.ending]));
      next = next.update({
        filter: (from) => !entries.has(from),
        add: [...entries].map(([offset, ending]) =>
          new NewlineStyle(ending).range(offset, offset + 1),
        ),
        sort: true,
      });
    }
    return next;
  },
});

export function newlineEntries(state: EditorState): NewlineEntry[] {
  const entries: NewlineEntry[] = [];
  const cursor = state.field(newlineField).iter();
  while (cursor.value) {
    entries.push({ offset: cursor.from, ending: cursor.value.ending });
    cursor.next();
  }
  return entries;
}

export function sameNewlines(left: EditorState, right: EditorState): boolean {
  const leftRanges = left.field(newlineField);
  const rightRanges = right.field(newlineField);
  if (leftRanges === rightRanges) return true;
  const a = leftRanges.iter();
  const b = rightRanges.iter();
  while (a.value && b.value) {
    if (a.from !== b.from || a.value.ending !== b.value.ending) return false;
    a.next();
    b.next();
  }
  return !a.value && !b.value;
}

export function preserveNewlines(entries: NewlineEntry[], ending: LineEnding): Extension {
  return [
    initialNewlines.of(entries),
    defaultEnding.init(() => ending),
    newlineField,
    invertedEffects.of((transaction) => {
      const defaults = transaction.effects.some((e) => e.is(setDefaultEnding))
        ? [setDefaultEnding.of(transaction.startState.field(defaultEnding))]
        : [];
      if (!transaction.docChanged && transaction.effects.some((e) => e.is(restoreNewlines))) {
        return [...defaults, restoreNewlines.of(newlineEntries(transaction.startState))];
      }
      if (!transaction.docChanged) return defaults;
      const removed: NewlineEntry[] = [];
      const previous = transaction.startState.field(newlineField);
      transaction.changes.iterChangedRanges((from, to) => {
        if (from === to) return;
        previous.between(from, to, (offset, _end, style) => {
          if (offset >= from && offset < to) removed.push({ offset, ending: style.ending });
        });
      });
      return removed.length ? [...defaults, restoreNewlines.of(removed)] : defaults;
    }),
  ];
}
