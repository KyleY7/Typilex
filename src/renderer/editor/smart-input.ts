import {
  EditorSelection,
  StateEffect,
  StateField,
  type EditorState,
  type TransactionSpec,
} from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { smartPunctuationMode } from './input-options';
import { escapedAt, proseAt } from './input-context';
import { smartQuote } from '../../shared/markdown/smart-punctuation';
import { syntaxTree } from '@codemirror/language';
import { IterMode, type SyntaxNode } from '@lezer/common';

interface PendingRun {
  from: number;
  source: string;
  text: string;
}
interface InputPlan {
  from: number;
  to: number;
  insert: string;
  run?: PendingRun;
}
const pendingRuns = StateEffect.define<readonly PendingRun[]>({
  map: (runs, changes) => runs.map((run) => ({ ...run, from: changes.mapPos(run.from, 1) })),
});
/** Only the latest active typing sequence is retained, bounded by the active cursor count. */
export const smartInputRuns = StateField.define<readonly PendingRun[]>({
  create: () => [],
  update(previous, transaction) {
    if (!previous.length && !transaction.effects.some((effect) => effect.is(pendingRuns)))
      return previous;
    const supplied = transaction.effects.filter((effect) => effect.is(pendingRuns));
    if (supplied.length) return supplied.flatMap((effect) => effect.value);
    return transaction.docChanged ||
      transaction.selection ||
      transaction.state.facet(smartPunctuationMode) !== 'input'
      ? []
      : previous;
  },
});
function context(
  state: EditorState,
  position: number,
): { before: string; after: string } | undefined {
  if (!proseAt(state, position) || escapedAt(state, position)) return;
  const line = state.doc.lineAt(position),
    raw = state.doc.sliceString(Math.max(line.from, position - 512), position);
  if (/<\/?[A-Za-z][\w:-]*(?:\s[^<>]*)?$/.test(raw)) return;
  const dollars: number[] = [];
  for (let index = 0; index < raw.length; index++)
    if (raw[index] === '$' && !escapedAt(state, Math.max(line.from, position - 512) + index))
      dollars.push(index);
  if (dollars.length % 2) {
    const pending = raw.slice(dollars.at(-1)! + 1);
    if (!/^\d[\d,.]*(?:\s|$)/.test(pending) && !/^\s/.test(pending)) return;
  }
  if (/^\s*\$\$[^$]*$/.test(raw)) return;
  let section: SyntaxNode | null = syntaxTree(state).cursorAt(
    position,
    -1,
    IterMode.IgnoreMounts,
  ).node;
  while (
    section &&
    !['Paragraph', 'Task', 'TableCell'].includes(section.name) &&
    !/^(?:ATX|Setext)Heading[1-6]$/.test(section.name)
  )
    section = section.parent;
  if (section) {
    const stack: string[] = [];
    syntaxTree(state).iterate({
      from: section.from,
      to: position,
      enter(node) {
        if (['InlineCode', 'InlineMath'].includes(node.name)) return false;
        if (node.name !== 'HTMLTag' || node.to > position) return;
        const tag = /^<(\/?)(code|kbd)(?=[\s/>])[\s\S]*>$/i.exec(
          state.doc.sliceString(node.from, node.to),
        );
        if (tag) {
          const name = tag[2]!.toLowerCase();
          if (tag[1]) {
            if (stack.at(-1) === name) stack.pop();
          } else if (!/\/\s*>$/.test(state.doc.sliceString(node.from, node.to))) stack.push(name);
        }
        return false;
      },
    });
    if (stack.length) return;
  }
  const before = Array.from(raw.replace(/[*_~^=]+$/u, '')).at(-1) ?? '';
  const after =
    Array.from(state.doc.sliceString(position, Math.min(line.to, position + 2)))[0] ?? '';
  return { before, after };
}
export function smartQuoteForInput(
  state: EditorState,
  position: number,
  quote: string,
): string | undefined {
  if (state.facet(smartPunctuationMode) !== 'input' || (quote !== '"' && quote !== "'")) return;
  const value = context(state, position);
  return value ? smartQuote(quote, value.before, value.after) : undefined;
}
export function smartInputTransaction(state: EditorState, text: string): TransactionSpec | false {
  if (
    state.readOnly ||
    state.facet(smartPunctuationMode) !== 'input' ||
    !['"', "'", '-', '.'].includes(text)
  )
    return false;
  let changed = false;
  const previous = state.field(smartInputRuns),
    plans = state.selection.ranges.map((range): InputPlan => {
      const plain = { from: range.from, to: range.to, insert: text };
      if (!range.empty) return plain;
      const value = context(state, range.from);
      if (!value) return plain;
      if (text === '"' || text === "'") {
        const quote = smartQuote(text, value.before, value.after);
        changed ||= quote !== text;
        return { ...plain, insert: quote };
      }
      const pending = previous.find(
        (run) => run.from + run.text.length === range.from && run.source[0] === text,
      );
      if (pending) {
        const raw = pending.source + text;
        const insert = raw.length === 3 && text === '-' ? '—' : raw;
        changed = true;
        return {
          from: pending.from,
          to: range.to,
          insert,
          ...(raw.length < 4 ? { run: { from: pending.from, source: raw, text: insert } } : {}),
        };
      }
      const line = state.doc.lineAt(range.from),
        before = state.doc.sliceString(Math.max(line.from, range.from - 6), range.from);
      const tail = new RegExp(text === '-' ? '-+$' : '\\.+$').exec(before)?.[0] ?? '';
      const raw = tail + text;
      if ((text === '-' && raw.length !== 2) || (text === '.' && raw.length !== 3)) return plain;
      const from = range.from - tail.length;
      if (!proseAt(state, from) || escapedAt(state, from)) return plain;
      const prefix = state.doc
        .sliceString(Math.max(line.from, from - 512), from)
        .replace(/^(?:\s*>\s*)*/, '')
        .replace(/^\s*(?:(?:[-+*]|\d+[.)])\s+)?/, '');
      if (text === '-' && !prefix.trim()) return plain;
      const insert = text === '-' ? '–' : '…';
      changed = true;
      return { from, to: range.to, insert, run: { from, source: raw, text: insert } };
    });
  if (!changed) return false;
  // A replacement must not consume an adjacent cursor or selection.
  if (
    plans.some(
      (plan, index) =>
        plan.from < state.selection.ranges[index]!.from &&
        index > 0 &&
        state.selection.ranges[index - 1]!.to >= plan.from,
    )
  )
    return false;
  let index = 0;
  const spec = state.changeByRange(() => {
    const plan = plans[index++]!;
    return {
      changes: plan,
      range: EditorSelection.cursor(plan.from + plan.insert.length),
      effects: pendingRuns.of(plan.run ? [plan.run] : []),
    };
  });
  return {
    ...spec,
    userEvent: 'input.typography',
    scrollIntoView: true,
    annotations: isolateHistory.of('full'),
  };
}
