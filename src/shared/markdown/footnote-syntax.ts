import { tags } from '@lezer/highlight';
import type { MarkdownConfig, Line } from '@lezer/markdown';

function definitionEnd(line: Line): number {
  if (line.indent >= line.baseIndent + 4 || !line.text.startsWith('[^', line.pos)) return -1;
  for (
    let position = line.pos + 2;
    position < line.text.length && position - line.pos <= 1001;
    position++
  ) {
    const character = line.text[position]!;
    if (character === ']' && position > line.pos + 2)
      return line.text[position + 1] === ':' ? position + 2 : -1;
    if (/\s|\[/.test(character)) return -1;
  }
  return -1;
}

/** Public composite blocks preserve ordinary Markdown parsing inside each definition. */
export const footnoteSyntax: MarkdownConfig = {
  defineNodes: [
    {
      name: 'FootnoteDefinition',
      block: true,
      composite(cx, line) {
        if (line.pos === line.text.length) return true;
        if (line.indent < line.baseIndent + 4) return false;
        const from = line.basePos;
        line.moveBaseColumn(line.baseIndent + 4);
        if (line.basePos > from)
          line.addMarker(
            cx.elt('FootnoteIndent', cx.lineStart + from, cx.lineStart + line.basePos),
          );
        return true;
      },
    },
    { name: 'FootnoteDefinitionMark', style: tags.processingInstruction },
    { name: 'FootnoteReference', style: tags.link },
    { name: 'FootnoteReferenceMark', style: tags.processingInstruction },
    { name: 'FootnoteLabel', style: tags.labelName },
    'FootnoteIndent',
  ],
  parseBlock: [
    {
      name: 'FootnoteDefinition',
      before: 'LinkReference',
      parse(cx, line) {
        const end = definitionEnd(line);
        if (end < 0) return false;
        const from = line.pos;
        cx.startComposite('FootnoteDefinition', from, 4);
        cx.addElement(
          cx.elt('FootnoteDefinitionMark', cx.lineStart + from, cx.lineStart + end, [
            cx.elt('FootnoteLabel', cx.lineStart + from + 2, cx.lineStart + end - 2),
          ]),
        );
        line.moveBase(line.skipSpace(end));
        return null;
      },
      endLeaf(_cx, line) {
        return definitionEnd(line) >= 0;
      },
    },
  ],
  parseInline: [
    {
      name: 'FootnoteReference',
      before: 'Link',
      parse(cx, next, position) {
        if (next !== 91 || cx.char(position + 1) !== 94) return -1;
        for (let end = position + 2; end < cx.end && end - position <= 1001; end++) {
          const character = cx.slice(end, end + 1);
          if (character === ']' && end > position + 2)
            return cx.addElement(
              cx.elt('FootnoteReference', position, end + 1, [
                cx.elt('FootnoteReferenceMark', position, position + 2),
                cx.elt('FootnoteLabel', position + 2, end),
                cx.elt('FootnoteReferenceMark', end, end + 1),
              ]),
            );
          if (/\s|\[/.test(character)) return -1;
        }
        return -1;
      },
    },
  ],
};
