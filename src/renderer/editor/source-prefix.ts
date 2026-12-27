import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
/** Structural prefixes only; never expand tabs belonging to the paragraph body. */
export function expandSourcePrefix(text: string, tabSize: number) {
  let result = '';
  for (const char of text)
    result += char === '\t' ? ' '.repeat(tabSize - (result.length % tabSize)) : char;
  return result;
}
export function sourceContinuationPrefix(
  state: EditorState,
  node: SyntaxNode | undefined,
  position: number,
) {
  const line = state.doc.lineAt(position),
    prefix = state.doc.sliceString(line.from, position).split('');
  const notes: Array<{ from: number; to: number }> = [];
  for (let current: SyntaxNode | null | undefined = node; current; current = current.parent) {
    if (current.name === 'ListItem') {
      const mark = current.getChild('ListMark');
      if (mark && mark.from >= line.from && mark.to <= position)
        for (let index = mark.from; index < mark.to; index++) prefix[index - line.from] = ' ';
    }
    if (current.name === 'FootnoteDefinition') {
      const mark = current.getChild('FootnoteDefinitionMark');
      if (mark && mark.from >= line.from && mark.to <= position) {
        let to = mark.to;
        while (to < position && /[ \t]/.test(state.doc.sliceString(to, to + 1))) to++;
        notes.push({ from: mark.from - line.from, to: to - line.from });
      }
    }
  }
  for (const note of notes.sort((a, b) => b.from - a.from))
    prefix.splice(note.from, note.to - note.from, '    ');
  return expandSourcePrefix(prefix.join(''), state.tabSize);
}
