import type { BlockParser, Line, MarkdownConfig } from '@lezer/markdown';

function opening(line: Line): { size: number; content: number } | undefined {
  if (line.indent >= line.baseIndent + 4 || line.next !== 35) return;
  const text = line.text.slice(line.pos),
    match = /^(#{1,6})(?=[^# \t]|$)/u.exec(text);
  if (!match) return;
  const size = match[1]!.length;
  return {
    size,
    content: line.pos + size + (text.slice(size).match(/^\p{White_Space}*/u)?.[0].length ?? 0),
  };
}
/** Optional tolerance; strict headings continue through the unmodified GFM parser. */
const looseHeadingParser: BlockParser = {
  name: 'LooseATXHeading',
  before: 'ATXHeading',
  endLeaf: (_context, line) => !!opening(line),
  parse(context, line) {
    const start = opening(line);
    if (!start) return false;
    const from = context.lineStart + line.pos,
      to = context.lineStart + line.text.length;
    const tail = /\p{White_Space}+(#+)\p{White_Space}*$/u.exec(line.text.slice(start.content));
    const contentTo = tail ? start.content + tail.index : line.text.length;
    const children = [
      context.elt('HeaderMark', from, context.lineStart + start.content),
      ...context.parser.parseInline(
        line.text.slice(start.content, contentTo),
        context.lineStart + start.content,
      ),
    ];
    if (tail) children.push(context.elt('HeaderMark', context.lineStart + contentTo, to));
    context.addElement(context.elt('ATXHeading' + start.size, from, to, children));
    context.nextLine();
    return true;
  },
};
Object.freeze(looseHeadingParser);
export const looseHeadingSyntax: MarkdownConfig = Object.freeze({
  parseBlock: Object.freeze([looseHeadingParser]),
});
