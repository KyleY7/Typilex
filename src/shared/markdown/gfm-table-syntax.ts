import {
  parser as commonMark,
  type BlockContext,
  type Element,
  type MarkdownConfig,
} from '@lezer/markdown';

interface RowParts {
  pipes: number[];
  cells: Array<{ from: number; to: number }>;
}

/** GFM splits before inline parsing: a backtick never protects an unescaped pipe. */
function rowParts(text: string): RowParts {
  const pipes: number[] = [];
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '\\') {
      index++;
      continue;
    }
    if (text[index] === '|') pipes.push(index);
  }
  const leading = /^[ \t]*/.exec(text)![0].length;
  const end = text.length - /[ \t]*$/.exec(text)![0].length;
  const boundaries = [0, ...pipes.map((pipe) => pipe + 1)];
  const cells: RowParts['cells'] = [];
  for (let index = 0; index < boundaries.length; index++) {
    const start = boundaries[index]!;
    const stop = pipes[index] ?? text.length;
    if (index === 0 && pipes[0] === leading) continue;
    if (index === boundaries.length - 1 && pipes.at(-1) === end - 1) continue;
    const from = start + /^[ \t]*/.exec(text.slice(start, stop))![0].length;
    let to = stop;
    while (to > from && /[ \t]/.test(text[to - 1]!)) {
      let slashes = 0;
      for (let previous = to - 2; previous >= from && text[previous] === '\\'; previous--)
        slashes++;
      if (slashes % 2) break;
      to--;
    }
    cells.push({ from, to });
  }
  return { pipes, cells };
}

function delimiterCells(text: string): number {
  const parts = rowParts(text);
  return parts.pipes.length &&
    parts.cells.length &&
    parts.cells.every((cell) => /^:?-+:?$/.test(text.slice(cell.from, cell.to)))
    ? parts.cells.length
    : 0;
}

function rowElements(cx: BlockContext, text: string, offset: number): Element[] {
  const parts = rowParts(text);
  return [
    ...parts.pipes.map((pipe) => cx.elt('TableDelimiter', offset + pipe, offset + pipe + 1)),
    ...parts.cells
      .filter((cell) => cell.from < cell.to)
      .map((cell) =>
        cx.elt(
          'TableCell',
          offset + cell.from,
          offset + cell.to,
          cx.parser.parseInline(text.slice(cell.from, cell.to), offset + cell.from),
        ),
      ),
  ].sort((a, b) => a.from - b.from);
}

function quoteCount(prefix: string): number {
  return [...prefix].filter((character) => character === '>').length;
}

function lookaheadContent(text: string, quotes: number, baseIndent: number): string | undefined {
  let rest = text;
  let indentation = 0;
  for (let index = 0; index <= quotes; index++) {
    const padding = /^[ \t]*/.exec(rest)![0];
    indentation += padding.replace(/\t/g, '    ').length;
    rest = rest.slice(padding.length);
    if (index === quotes) break;
    if (!rest.startsWith('>')) return;
    rest = rest.slice(1);
    if (rest.startsWith(' ')) rest = rest.slice(1);
  }
  if (rest.startsWith('>') || indentation < Math.max(0, baseIndent - quotes * 2)) return;
  return rest;
}

function interrupts(text: string): boolean {
  const first = commonMark.parse(text).topNode.firstChild?.name ?? '';
  if (first === 'OrderedList') return /^1[.)][ \t]+\S/.test(text);
  if (first === 'BulletList' && /^[-+*][ \t]*$/.test(text)) return false;
  return /^(?:ATXHeading[1-6]|HorizontalRule|BulletList|Blockquote|FencedCode|HTMLBlock)$/.test(
    first,
  );
}

/** Shared pure repair for the single-dash/list ambiguity; other tables stay upstream. */
export const gfmShortDelimiterTable: MarkdownConfig = {
  parseBlock: [
    {
      name: 'GFMShortDelimiterTable',
      before: 'SetextHeading',
      parse(cx, line) {
        const header = line.text.slice(line.pos);
        if (!header.includes('|')) return false;
        const quotes = quoteCount(line.text.slice(0, line.pos));
        const peek = lookaheadContent(cx.peekLine(), quotes, line.baseIndent);
        if (!peek || !/^-\s+\|/.test(peek)) return false;
        const parts = rowParts(header);
        if (
          !parts.pipes.length ||
          !parts.cells.length ||
          delimiterCells(peek) !== parts.cells.length
        )
          return false;
        const from = cx.lineStart + line.pos;
        const nodes = [
          cx.elt(
            'TableHeader',
            from,
            cx.lineStart + line.text.length,
            rowElements(cx, header, from),
          ),
        ];
        if (!cx.nextLine()) return false;
        nodes.push(
          ...line.markers,
          cx.elt('TableDelimiter', cx.lineStart + line.pos, cx.lineStart + line.text.length),
        );
        let to = cx.lineStart + line.text.length;
        while (cx.nextLine()) {
          const content = line.text.slice(line.pos);
          if (!content || quoteCount(line.text.slice(0, line.pos)) !== quotes) break;
          if (line.indent < line.baseIndent + 4 && interrupts(content)) break;
          const start = cx.lineStart + line.pos;
          nodes.push(
            ...line.markers,
            cx.elt(
              'TableRow',
              start,
              cx.lineStart + line.text.length,
              rowElements(cx, content, start),
            ),
          );
          to = cx.lineStart + line.text.length;
        }
        cx.addElement(cx.elt('Table', from, to, nodes));
        return true;
      },
    },
  ],
};
