import { EditorState, StateField, Transaction, type Extension } from '@codemirror/state';
import { history, historyField, undo, redo, undoDepth, redoDepth } from '@codemirror/commands';
import type { LineEnding, NewlineEntry } from '../../shared/contracts';
import { restoreNewlines, setDefaultEnding } from './newlines';

// CodeMirror serializes edits, but not inverted effects. Sample just those effects on
// a detached state with no preview, parser or view plugins. Do not dispatch to the document.
type Branch = Record<number, NewlineEntry[]>;
export interface HistoryEndings {
  undo: Branch;
  redo: Branch;
  defaults?: { undo: Record<number, LineEnding>; redo: Record<number, LineEnding> };
}
export function captureHistoryEndings(source: EditorState): HistoryEndings {
  const minimal = EditorState.create({
    doc: source.doc,
    selection: source.selection,
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      historyField.init(() => source.field(historyField)),
      history(),
      restoredEndings(source.field(endings, false)),
    ],
  });
  const defaults: NonNullable<HistoryEndings['defaults']> = { undo: {}, redo: {} };
  function collect(command: typeof undo, depth: typeof undoDepth) {
    const entries: Branch = {};
    let state = minimal;
    for (let count = depth(state); count > 0; count--) {
      const next: NewlineEntry[] = [];
      if (
        !command({
          state,
          dispatch: (transaction) => {
            for (const effect of transaction.effects) {
              if (effect.is(restoreNewlines)) next.push(...effect.value);
              if (effect.is(setDefaultEnding))
                defaults[command === undo ? 'undo' : 'redo'][count] = effect.value;
            }
            state = transaction.state;
          },
        })
      )
        break;
      if (next.length) entries[count] = next;
    }
    return entries;
  }
  return { undo: collect(undo, undoDepth), redo: collect(redo, redoDepth), defaults };
}

const endings = StateField.define<HistoryEndings>({
  create: () => ({ undo: {}, redo: {} }),
  update(previous, tr) {
    if (!tr.docChanged && !tr.effects.some((e) => e.is(restoreNewlines) || e.is(setDefaultEnding)))
      return previous;
    const undoing = tr.isUserEvent('undo'),
      redoing = tr.isUserEvent('redo');
    if (undoing || redoing) {
      const side = undoing ? 'undo' : 'redo';
      const index = undoing ? undoDepth(tr.startState) : redoDepth(tr.startState);
      const defaults = previous.defaults;
      if (!previous[side][index] && !defaults?.[side]?.[index]) return previous;
      const remaining = { ...previous[side] };
      delete remaining[index];
      const rest = { ...defaults?.[side] };
      delete rest[index];
      return {
        ...previous,
        [side]: remaining,
        defaults: defaults ? { ...defaults, [side]: rest } : undefined,
      };
    }
    if (tr.annotation(Transaction.addToHistory) === false) return { undo: {}, redo: {} };
    return Object.keys(previous.redo).length || Object.keys(previous.defaults?.redo ?? {}).length
      ? {
          undo: previous.undo,
          redo: {},
          defaults: { undo: previous.defaults?.undo ?? {}, redo: {} },
        }
      : previous;
  },
});

export function restoredEndings(initial?: HistoryEndings): Extension {
  if (!initial) return [];
  return [
    endings.init(() => initial),
    EditorState.transactionExtender.of((tr) => {
      const side = tr.isUserEvent('undo') ? 'undo' : tr.isUserEvent('redo') ? 'redo' : null;
      if (!side) return null;
      const history = tr.startState.field(endings);
      const index = side === 'undo' ? undoDepth(tr.startState) : redoDepth(tr.startState);
      const entries = history[side][index],
        ending = history.defaults?.[side]?.[index];
      const effects = [
        ...(entries?.length ? [restoreNewlines.of(entries)] : []),
        ...(ending ? [setDefaultEnding.of(ending)] : []),
      ];
      return effects.length ? { effects } : null;
    }),
  ];
}
