import { InlineContext, type MarkdownConfig } from '@lezer/markdown';

/** Probe a destination without consuming delimiters or invalidating outer references. */
function inlineDestination(cx: InlineContext, opening: number): boolean {
  let position = cx.skipSpace(opening + 1);
  const first = cx.char(position);
  if (first === 60) {
    let end = position + 1;
    while (end < cx.end && cx.char(end) !== 62) {
      if (cx.char(end) === 60 || cx.char(end) === 10) return false;
      end++;
    }
    if (end === cx.end) return false;
    position = end + 1;
  } else {
    let depth = 0,
      escaped = false;
    while (position < cx.end) {
      const next = cx.char(position);
      if ([9, 10, 13, 32].includes(next)) break;
      if (escaped) escaped = false;
      else if (next === 92) escaped = true;
      else if (next === 40) depth++;
      else if (next === 41) {
        if (depth === 0) break;
        depth--;
      }
      position++;
    }
  }
  const destinationEnd = position;
  position = cx.skipSpace(position);
  if (position > destinationEnd && [34, 39, 40].includes(cx.char(position))) {
    const closing = cx.char(position) === 40 ? 41 : cx.char(position);
    let cursor = position + 1,
      escaped = false;
    while (cursor < cx.end) {
      const next = cx.char(cursor++);
      if (escaped) escaped = false;
      else if (next === 92) escaped = true;
      else if (next === closing) {
        position = cx.skipSpace(cursor);
        break;
      }
    }
  }
  return cx.char(position) === 41;
}

/** Preserve unresolved nested reference candidates until the semantic index resolves them. */
export const referenceCandidates: MarkdownConfig = {
  parseInline: [
    {
      name: 'ReferenceEnd',
      before: 'LinkEnd',
      parse(cx, next, position) {
        if (next !== 93 || (cx.char(position + 1) === 40 && inlineDestination(cx, position + 1)))
          return -1;
        const link = cx.findOpeningDelimiter(InlineContext.linkStart);
        const image = cx.findOpeningDelimiter(InlineContext.imageStart);
        const index = Math.max(link ?? -1, image ?? -1);
        if (index < 0) return -1;
        const opening = cx.getDelimiterAt(index);
        if (!opening) return -1;
        let end = position + 1,
          labelEnd = -1;
        if (cx.char(end) === 91) {
          let escaped = false;
          for (
            let cursor = end + 1, count = 0;
            cursor < cx.end && count < 1000;
            cursor++, count++
          ) {
            const character = cx.char(cursor);
            if (escaped) escaped = false;
            else if (character === 92) escaped = true;
            else if (character === 91) break;
            else if (character === 93) {
              labelEnd = cursor + 1;
              break;
            }
          }
        }
        const content = cx.takeContent(index);
        content.unshift(cx.elt('LinkMark', opening.from, opening.to));
        content.push(cx.elt('LinkMark', position, end));
        if (labelEnd >= 0) {
          content.push(cx.elt('LinkLabel', end, labelEnd));
          end = labelEnd;
        }
        return cx.addElement(
          cx.elt(
            opening.type === InlineContext.imageStart ? 'Image' : 'Link',
            opening.from,
            end,
            content,
          ),
        );
      },
    },
  ],
};
