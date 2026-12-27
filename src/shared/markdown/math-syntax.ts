import { countColumn } from '@codemirror/state';
import { BlockContext, type Element, type Line, type MarkdownConfig } from '@lezer/markdown';
import type { Input } from '@lezer/common';
import { tags } from '@lezer/highlight';
import { sourceLine, type SourceLine } from './document-syntax';
import { recordBlockLookahead } from './block-lookahead';

function escaped(text: string, position: number): boolean {
  let slashes = 0;
  while (position > slashes && text[position - slashes - 1] === '\\') slashes++;
  return slashes % 2 === 1;
}
/** A dollar run is exactly the requested length; escaped delimiters remain TeX. */
function closingPair(text: string, start: number): number {
  for (let position = start; position < text.length - 1; position++)
    if (
      text.startsWith('$$', position) &&
      text[position - 1] !== '$' &&
      text[position + 2] !== '$' &&
      !escaped(text, position)
    )
      return /^[ \t\r]*$/.test(text.slice(position + 2)) ? position : -2;
  return -1;
}

export const inlineMathSyntax: MarkdownConfig = {
  defineNodes: [
    { name: 'InlineMath', style: tags.special(tags.content) },
    { name: 'MathMark', style: tags.processingInstruction },
    'MathContent',
  ],
  parseInline: [
    {
      name: 'InlineMath',
      parse(cx, next, position) {
        if (
          next !== 36 ||
          cx.char(position - 1) === 36 ||
          cx.char(position + 1) === 36 ||
          !cx.char(position + 1) ||
          /\s/.test(cx.slice(position + 1, position + 2))
        )
          return -1;
        for (let end = position + 2; end < cx.end; end++) {
          if (cx.char(end) !== 36) continue;
          let slashes = 0;
          for (let offset = end - 1; offset > position && cx.char(offset) === 92; offset--)
            slashes++;
          if (slashes % 2) continue;
          // The first unescaped delimiter decides this candidate. Failed currency
          // or whitespace candidates do not repeatedly scan the same long suffix.
          if (
            cx.char(end + 1) === 36 ||
            cx.char(end - 1) === 36 ||
            /\s/.test(cx.slice(end - 1, end)) ||
            /[0-9]/.test(cx.slice(end + 1, end + 2))
          )
            return -1;
          return cx.addElement(
            cx.elt('InlineMath', position, end + 1, [
              cx.elt('MathMark', position, position + 1),
              cx.elt('MathContent', position + 1, end),
              cx.elt('MathMark', end, end + 1),
            ]),
          );
        }
        return -1;
      },
    },
  ],
};

interface InputContext {
  input: Input;
  ranges: readonly { from: number; to: number }[];
}
const inputs = new WeakMap<BlockContext, InputContext>();
interface Continuation {
  indents: number[];
}

/** Convert actual list/footnote entry markers to their continuation indentation. */
function continuation(cx: BlockContext, line: Line): Continuation | undefined {
  const groups = [false];
  for (let depth = 1; depth < cx.depth; depth++) {
    const name = cx.parentType(depth).name;
    if (name === 'Blockquote') groups.push(false);
    else if (name === 'ListItem' || name === 'FootnoteDefinition') groups[groups.length - 1] = true;
  }
  let prefix = line.text.slice(0, line.basePos);
  prefix = prefix.replace(/\[\^[^\s\]]+\]:[ \t]*/g, '    ');
  const segments = prefix.split('>');
  if (segments.length !== groups.length) return;
  const indents = segments.map((segment, index) => {
    if (index && /^[ \t]/.test(segment)) segment = segment.slice(1);
    return groups[index] ? countColumn(segment, 4) : 0;
  });
  const overshoot = line.countIndent(line.basePos) - line.baseIndent;
  if (overshoot > 0 && indents.at(-1))
    indents[indents.length - 1] = Math.max(0, indents.at(-1)! - overshoot);
  return { indents };
}

function contentStart(text: string, context: Continuation): number | undefined {
  if (!text.trim() && context.indents.length === 1) return text.length;
  let position = 0,
    column = 0;
  for (let index = 0; index < context.indents.length; index++) {
    const goal = column + context.indents[index]!;
    while (column < goal && /[ \t]/.test(text[position] ?? '')) {
      column += text[position] === '\t' ? 4 - (column % 4) : 1;
      position++;
    }
    if (column < goal) return;
    if (index === context.indents.length - 1) break;
    // A quote marker allows at most three columns of extra indentation.
    const before = column;
    while (/[ \t]/.test(text[position] ?? '') && column - before < 3) {
      column += text[position] === '\t' ? 4 - (column % 4) : 1;
      position++;
    }
    if (column - before > 3 || text[position] !== '>') return;
    position++;
    column++;
    if (/[ \t]/.test(text[position] ?? '')) {
      column += text[position] === '\t' ? 4 - (column % 4) : 1;
      position++;
    }
  }
  return position;
}

interface MathLine {
  line: SourceLine;
  from: number;
  to: number;
}
interface BlockSpan {
  from: number;
  to: number;
  closeFrom: number;
  closeLineFrom: number;
  readTo: number;
  throughEnd: boolean;
  lines: MathLine[];
}
function blockSpan(
  cx: BlockContext,
  line: Line,
  owner = cx.lineStart + line.pos,
): BlockSpan | undefined {
  const saved = inputs.get(cx),
    context = continuation(cx, line);
  if (
    !saved ||
    !context ||
    line.indent >= line.baseIndent + 4 ||
    !line.text.startsWith('$$', line.pos) ||
    line.text[line.pos + 2] === '$'
  )
    return;
  const from = cx.lineStart + line.pos,
    range = saved.ranges.find((range) => range.from <= from && range.to >= from + 2);
  if (!range) return;
  let physical = sourceLine(saved.input, cx.lineStart),
    start = from + 2;
  const failed = (): undefined => {
    recordBlockLookahead(cx, owner, physical.next, physical.next === physical.to);
    return;
  };
  const lines: MathLine[] = [];
  for (;;) {
    const relative = start - physical.from,
      close = closingPair(physical.text, relative);
    if (close === -2) return failed();
    const to = close >= 0 ? physical.from + close : physical.to;
    lines.push({ line: physical, from: start, to });
    if (close >= 0 && to + 2 <= range.to)
      return {
        from,
        to: to + 2,
        closeFrom: to,
        closeLineFrom: physical.from,
        readTo: physical.next,
        throughEnd: physical.next === physical.to,
        lines,
      };
    if (physical.next <= physical.to || physical.next >= range.to) return failed();
    physical = sourceLine(saved.input, physical.next);
    if (physical.to > range.to) return failed();
    const prefix = contentStart(physical.text, context);
    if (prefix === undefined) return failed();
    start = physical.from + prefix;
  }
}

export const blockMathSyntax: MarkdownConfig = {
  defineNodes: [
    { name: 'BlockMath', block: true, style: tags.special(tags.content) },
    { name: 'MathMark', style: tags.processingInstruction },
    'MathLine',
    'MathPrefix',
  ],
  wrap(inner, input, _fragments, ranges) {
    if (inner instanceof BlockContext) inputs.set(inner, { input, ranges });
    return inner;
  },
  parseBlock: [
    {
      name: 'BlockMath',
      before: 'HorizontalRule',
      parse(cx, line) {
        const span = blockSpan(cx, line);
        if (!span) return false;
        recordBlockLookahead(cx, span.from, span.readTo, span.throughEnd);
        const children: Element[] = [cx.elt('MathMark', span.from, span.from + 2)];
        for (const entry of span.lines) {
          if (entry.line.from > span.from && entry.from > entry.line.from)
            children.push(cx.elt('MathPrefix', entry.line.from, entry.from));
          children.push(cx.elt('MathLine', entry.from, entry.to));
        }
        children.push(cx.elt('MathMark', span.closeFrom, span.to));
        while (cx.lineStart < span.closeLineFrom && cx.nextLine()) {
          /* complete, validated extent */
        }
        cx.nextLine();
        cx.addElement(cx.elt('BlockMath', span.from, span.to, children));
        return true;
      },
      endLeaf(cx, line, leaf) {
        const span = blockSpan(cx, line, leaf.start);
        if (span) recordBlockLookahead(cx, leaf.start, span.readTo, span.throughEnd);
        return !!span;
      },
    },
  ],
};
