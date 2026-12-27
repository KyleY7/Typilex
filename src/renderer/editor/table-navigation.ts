import {
  ChangeSet,
  EditorSelection,
  Prec,
  type EditorState,
  type Extension,
  type TransactionSpec,
} from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { isolateHistory } from '@codemirror/commands';
import { EditorView, keymap } from '@codemirror/view';
import { navigateTableCell, tableAt } from './tables';

/** False delegates to normal Tab handling; an empty spec consumes Tab without editing. */
export function tableNavigationTransaction(
  state: EditorState,
  forward: boolean,
): TransactionSpec | false {
  const tree = syntaxTree(state);
  const models = state.selection.ranges.map((range) => tableAt(state.doc, tree, range.head));
  if (models.every((model) => !model)) {
    let uncertain = false;
    for (const range of state.selection.ranges) {
      if (range.head > tree.length) return {};
      const line = state.doc.lineAt(range.head);
      tree.iterate({
        from: line.from,
        to: line.to,
        enter(ref) {
          if (ref.name === 'Table') {
            uncertain = true;
            return false;
          }
        },
      });
    }
    return uncertain ? {} : false;
  }
  if (state.readOnly || models.some((model) => !model)) return {};
  for (let index = 0; index < models.length; index++) {
    const range = state.selection.ranges[index]!;
    if (range.empty) continue;
    const model = models[index]!;
    if (
      ![model.header, ...model.rows].some((row) =>
        row.cells.some(
          (cell) => !cell.missing && cell.rawFrom <= range.from && cell.rawTo >= range.to,
        ),
      )
    )
      return {};
  }
  const plans = models.map((model, index) =>
    navigateTableCell(model!, state.selection.ranges[index]!.head, forward),
  );
  const insertions = new Map<number, string>();
  for (const plan of plans)
    if (plan.change) {
      const previous = insertions.get(plan.change.from);
      if (previous !== undefined && previous !== plan.change.insert) return {};
      insertions.set(plan.change.from, plan.change.insert);
    }
  const changes = ChangeSet.of(
    [...insertions].sort(([a], [b]) => a - b).map(([from, insert]) => ({ from, insert })),
    state.doc.length,
  );
  const ranges = plans.map((plan) => {
    const offset = plan.change ? changes.mapPos(plan.change.from, -1) - plan.change.from : 0;
    return EditorSelection.range(
      plan.change ? plan.anchor + offset : changes.mapPos(plan.anchor, -1),
      plan.change ? plan.head + offset : changes.mapPos(plan.head, -1),
    );
  });
  return {
    changes,
    selection: EditorSelection.create(ranges, state.selection.mainIndex),
    scrollIntoView: true,
    userEvent: changes.empty ? 'select.table' : 'input.table',
    ...(changes.empty ? {} : { annotations: isolateHistory.of('full') }),
  };
}

export function tableCellNavigation(composing: (state: EditorState) => boolean): Extension {
  const move =
    (forward: boolean) =>
    (view: EditorView): boolean => {
      if (view.composing || view.compositionStarted || composing(view.state)) return false;
      if (!view.state.facet(EditorView.editable)) return false;
      const spec = tableNavigationTransaction(view.state, forward);
      if (spec === false) return false;
      if (Object.keys(spec).length) view.dispatch(spec);
      return true;
    };
  return Prec.highest(
    keymap.of([
      { key: 'Tab', run: move(true) },
      { key: 'Shift-Tab', run: move(false) },
    ]),
  );
}
