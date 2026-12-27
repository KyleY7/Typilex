import type { Text } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import type { SourceRange } from './inline-types';

export interface CodeSpanEdit extends SourceRange {
  text: string;
}
export interface CodeSpanSource {
  from: number;
  to: number;
  text: string;
  edits: CodeSpanEdit[];
}
function columns(text: string, start = 0): number {
  let column = start;
  for (const character of text) column += character === '\t' ? 4 - (column % 4) : 1;
  return column;
}

/** Pure logical code content plus local edits; never rewrite the source document. */
export function codeSpanSource(doc: Text, node: SyntaxNode): CodeSpanSource | undefined {
  if (node.name !== 'InlineCode') return;
  const marks = node.getChildren('CodeMark');
  if (marks.length !== 2) return;
  const from = marks[0]!.to,
    to = marks[1]!.from;
  if (from >= to) return;
  const edits: CodeSpanEdit[] = [];
  const prefixes = new Map<number, number>();
  const visit = (parent: SyntaxNode): void => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.name === 'QuoteMark' || child.name === 'FootnoteIndent') {
        const start = Math.max(from, doc.lineAt(child.from).from);
        const end = Math.min(
          to,
          child.to +
            (child.name === 'QuoteMark' && /^[ \t]$/.test(doc.sliceString(child.to, child.to + 1))
              ? 1
              : 0),
        );
        prefixes.set(start, Math.max(prefixes.get(start) ?? start, end));
      } else visit(child);
    }
  };
  const first = doc.lineAt(from),
    last = doc.lineAt(to);
  if (first.number !== last.number) {
    visit(node);
    let indent = 0;
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (parent.name !== 'ListItem') continue;
      const marker = parent.getChild('ListMark');
      if (!marker) continue;
      const line = doc.lineAt(marker.from),
        start = columns(doc.sliceString(line.from, marker.to));
      const whitespace = /^[ \t]*/.exec(doc.sliceString(marker.to, line.to))![0];
      const width = columns(whitespace, start) - start;
      indent = start + (width >= 1 && width <= 4 ? width : 1);
      for (let owner = parent.parent; owner; owner = owner.parent) {
        if (owner.name !== 'FootnoteDefinition') continue;
        const label = owner.getChild('FootnoteDefinitionMark');
        if (!label || doc.lineAt(label.from).number !== line.number) continue;
        const body = label.to + /^[ \t]*/.exec(doc.sliceString(label.to, line.to))![0].length;
        indent -=
          columns(doc.sliceString(line.from, body)) -
          (columns(doc.sliceString(line.from, label.from)) + 4);
      }
      break;
    }
    for (let number = first.number + 1; number <= last.number; number++) {
      const line = doc.line(number),
        prefix = prefixes.get(line.from) ?? line.from;
      let at = prefix,
        column = columns(doc.sliceString(line.from, prefix));
      while (at < Math.min(to, line.to) && column < indent) {
        const character = doc.sliceString(at, at + 1);
        if (character !== ' ' && character !== '\t') break;
        const next = column + (character === '\t' ? 4 - (column % 4) : 1);
        if (next > indent) {
          edits.push({ from: at, to: at + 1, text: ' '.repeat(next - indent) });
          at++;
          break;
        }
        column = next;
        at++;
      }
      if (at > line.from) {
        const partial = edits.at(-1);
        const end = partial?.from === at - 1 ? partial.from : at;
        if (end > line.from) edits.push({ from: line.from, to: end, text: '' });
      }
      const lf = line.from - 1;
      if (lf >= from) edits.push({ from: lf, to: lf + 1, text: ' ' });
    }
  }
  for (let owner = node.parent; owner; owner = owner.parent) {
    if (owner.name !== 'TableCell') continue;
    for (const match of doc.sliceString(from, to).matchAll(/\\\|/g))
      edits.push({ from: from + match.index, to: from + match.index + 1, text: '' });
    break;
  }
  edits.sort((a, b) => a.from - b.from);
  const parts: Array<CodeSpanEdit> = [];
  let position = from;
  for (const edit of edits) {
    if (edit.from > position)
      parts.push({ from: position, to: edit.from, text: doc.sliceString(position, edit.from) });
    parts.push(edit);
    position = edit.to;
  }
  if (position < to) parts.push({ from: position, to, text: doc.sliceString(position, to) });
  let text = parts.map((p) => p.text).join('');
  if (text.startsWith(' ') && text.endsWith(' ') && /[^ ]/.test(text)) {
    const head = parts.find((p) => p.text),
      tail = parts.findLast((p) => p.text);
    if (head) {
      if (head.text === doc.sliceString(head.from, head.to))
        edits.push({ from: head.from, to: head.from + 1, text: '' });
      else head.text = head.text.slice(1);
    }
    if (tail) {
      if (tail.text === doc.sliceString(tail.from, tail.to))
        edits.push({ from: tail.to - 1, to: tail.to, text: '' });
      else tail.text = tail.text.slice(0, -1);
    }
    text = text.slice(1, -1);
  }
  return { from, to, text, edits: edits.sort((a, b) => a.from - b.from) };
}
