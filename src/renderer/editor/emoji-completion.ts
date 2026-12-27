import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import { emojiNames } from '../../shared/markdown/emoji';
import { inputOptions } from './input-options';
import { escapedAt, proseAt } from './input-context';
import { syntaxOptions } from './syntax-options';

export function emojiCompletion(context: CompletionContext): CompletionResult | null {
  const { state, pos } = context;
  if (
    state.readOnly ||
    !state.facet(syntaxOptions).emoji ||
    state.selection.ranges.some((range) => !range.empty) ||
    (!context.explicit && !state.field(inputOptions).emojiAutomatic) ||
    !proseAt(state, pos)
  )
    return null;
  const line = state.doc.lineAt(pos),
    before = state.doc.sliceString(Math.max(line.from, pos - 66), pos);
  const match = /(?:^|[^\p{L}\p{N}_:])(:([a-zA-Z0-9_+-]{0,64}))$/u.exec(before);
  if (!match) return null;
  const name = match[2]!,
    from = pos - name.length - 1;
  if (escapedAt(state, from) || (!context.explicit && name.length < 2)) return null;
  const query = name.toLowerCase();
  const options = emojiNames
    .filter((entry) => entry.name.startsWith(query))
    .slice(0, 64)
    .map((entry) => ({
      label: ':' + entry.name + ':',
      displayLabel: entry.emoji + '  :' + entry.name + ':',
      detail: 'Emoji',
      type: 'text',
    }));
  if (!options.length) return null;
  const to = state.doc.sliceString(pos, pos + 1) === ':' ? pos + 1 : pos;
  return { from, to, options, filter: false };
}
