import { tr } from '../../shared/i18n';
import { EditorSelection, type EditorState, type TransactionSpec } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import type { FormatCommand } from '../../shared/markdown/format-actions';
import { clipboardTableMarkdown, markdownCell } from './table-clipboard';
import { ensureSyntaxTree } from '@codemirror/language';
import { inlineSemanticSpans } from '../../shared/markdown/inline-projection';

export function clearInlineFormat(state: EditorState): TransactionSpec | null {
  if (state.readOnly) return null;
  const ranges = state.selection.ranges;
  const tree = ensureSyntaxTree(state, state.doc.lineAt(ranges[ranges.length - 1].to).to, 50);
  if (!tree) return null;
  const changes: { from: number; to: number }[] = [];
  tree.iterate({
    from: ranges[0].from,
    to: ranges[ranges.length - 1].to,
    enter(ref) {
      if (!/^(Paragraph|Task|TableCell|(?:ATX|Setext)Heading[1-6])$/.test(ref.name)) return;
      for (const span of inlineSemanticSpans(state.doc, ref.node)) {
        if (!span.mark || span.mark.style === 'comment' || span.mark.style === 'link') continue;
        if (
          !ranges.some((r) =>
            r.empty
              ? r.from >= span.from && r.from <= span.to
              : r.from <= span.mark!.from && r.to >= span.mark!.to,
          )
        )
          continue;
        for (const { from, to } of span.hidden) changes.push({ from, to });
      }
      return false;
    },
  });
  if (!changes.length) return null;
  changes.sort((a, b) => a.from - b.from);
  return {
    changes,
    annotations: isolateHistory.of('full'),
    userEvent: 'input.clearFormat',
    scrollIntoView: true,
  };
}

const markers = {
  'format.bold': ['**', '**'],
  'format.italic': ['*', '*'],
  'format.underline': ['<u>', '</u>'],
} as const;
export function formatTransaction(
  state: EditorState,
  command: Exclude<FormatCommand, 'format.math'>,
): TransactionSpec | null {
  if (state.readOnly) return null;
  const history = {
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
    userEvent: 'input.format',
  };
  if (command === 'format.bold' || command === 'format.italic' || command === 'format.underline') {
    const [open, close] = markers[command];
    const ranges = state.selection.ranges;
    let currentRange = 0;
    const spec = state.changeByRange((range) => {
      const { from, to } = range;
      const left = from - open.length,
        right = to + close.length;
      const wrapped =
        left >= 0 &&
        right <= state.doc.length &&
        state.sliceDoc(left, from) === open &&
        state.sliceDoc(to, right) === close;
      const stars = (direction: number) => {
        let n = 0;
        for (
          let i = direction < 0 ? from - 1 : to;
          i >= 0 && i < state.doc.length && n < 4 && state.sliceDoc(i, i + 1) === '*';
          i += direction
        )
          n++;
        return n;
      };
      const single = command !== 'format.italic' || Math.min(stars(-1), stars(1)) % 2 === 1;
      const index = currentRange++;
      const remove =
        wrapped &&
        single &&
        (!index || ranges[index - 1].to + close.length <= left) &&
        (index === ranges.length - 1 || ranges[index + 1].from - open.length >= right);
      const shift = remove ? -open.length : open.length;
      return {
        changes: remove
          ? [
              { from: left, to: from },
              { from: to, to: right },
            ]
          : [
              { from, insert: open },
              { from: to, insert: close },
            ],
        range: EditorSelection.range(range.anchor + shift, range.head + shift),
      };
    });
    return { ...spec, ...history };
  }
  if (state.selection.ranges.length !== 1) return null;
  const { from, to } = state.selection.main;
  const selected = state.sliceDoc(from, to);
  const block = command !== 'format.link';
  const before = block && from > state.doc.lineAt(from).from ? '\n\n' : '';
  const after = block && to < state.doc.lineAt(to).to ? '\n\n' : '';
  let body: string, offset: number, size: number;
  if (command === 'format.fence') {
    let width = 3;
    for (const m of selected.matchAll(/`+/g)) width = Math.max(width, m[0].length + 1);
    const fence = '`'.repeat(width);
    body = fence + '\n' + selected + '\n' + fence;
    offset = fence.length + 1;
    size = selected.length;
  } else if (command === 'format.table') {
    const title = selected || tr('列一');
    body = clipboardTableMarkdown({
      rows: [
        [title, tr('列二')],
        ['', ''],
      ],
      alignments: [null, null],
    });
    offset = 2;
    size = markdownCell(title).length;
  } else {
    const label = selected || tr('链接');
    body = '[' + label + '](https://)';
    offset = label.length + 3;
    size = 8;
  }
  const start = from + before.length + offset;
  return {
    ...history,
    changes: { from, to, insert: before + body + after },
    selection: EditorSelection.range(start, start + size),
  };
}
