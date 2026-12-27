import type { MarkdownIt, StateBlock } from 'markdown-it';
import type { SyntaxOptions } from './syntax-options';
import type { FormattingOptions } from './formatting-options';

const interrupt = { alt: ['paragraph', 'reference', 'blockquote', 'list'] };
const lineText = (state: StateBlock, line: number) =>
  state.src.slice(state.bMarks[line]! + state.tShift[line]!, state.eMarks[line]);
const indented = (state: StateBlock, line: number) => state.sCount[line]! - state.blkIndent >= 4;
// CommonMark type-6 block tags interrupt prose even when HTML interpretation is
// disabled. Raw-text closing tags and arbitrary inline tags do not.
const literalHtmlBoundary = new RegExp(
  '^<(?:\\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|section|source|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\\s|/?>|$)|(?:script|pre|style)(?=[\\s>]|$)|!--|\\?)',
  'i',
);

function closingMath(text: string, from: number): number {
  for (let at = from; at < text.length - 1; at++) {
    if (text[at] !== '$' || text[at + 1] !== '$' || text[at - 1] === '$' || text[at + 2] === '$')
      continue;
    let slashes = 0;
    for (let before = at - 1; before >= 0 && text[before] === '\\'; before--) slashes++;
    if (slashes % 2) continue;
    return /^[ \t]*$/.test(text.slice(at + 2)) ? at : -2;
  }
  return -1;
}

/** Block extraction uses markdown-it container/indent state, never editor source ranges. */
export function installExportBlocks(
  md: MarkdownIt,
  options: SyntaxOptions,
  formatting: Readonly<FormattingOptions>,
): void {
  // The default parser's final public rule is its paragraph fallback. Retain its
  // boundary/container decisions, then recover logical trailing whitespace that
  // CommonMark's normal HTML path discards but the editor visibly preserves.
  const paragraphFallback = md.block.ruler.getRules('').at(-1);
  if (!paragraphFallback) throw new Error('Missing independent paragraph fallback');
  md.block.ruler.at('paragraph', (state, start, end, silent) => {
    const first = state.tokens.length;
    const matched = paragraphFallback(state, start, end, silent);
    if (matched && !silent) {
      const inline = state.tokens.slice(first).find((token) => token.type === 'inline');
      if (inline)
        inline.content = state
          .getLines(start, state.line, state.blkIndent, false)
          .replace(/^[ \t]+/, '');
    }
    return matched;
  });
  if (!options.html)
    md.block.ruler.before(
      'paragraph',
      'myeditor_literal_html_boundary',
      (state, start, _end, silent) =>
        silent &&
        !indented(state, start) &&
        (literalHtmlBoundary.test(lineText(state, start)) ||
          /^<!(?:[A-Z]|\[CDATA\[)/.test(lineText(state, start))),
      interrupt,
    );
  if (!options.fencedCode)
    md.block.ruler.before(
      'fence',
      'myeditor_literal_fence_boundary',
      (state, start, _end, silent) =>
        silent && !indented(state, start) && /^(?:`{3,}(?!.*`)|~{3,})/.test(lineText(state, start)),
      interrupt,
    );

  if (options.frontmatter)
    md.block.ruler.before('hr', 'myeditor_frontmatter', (state, start, end, silent) => {
      if (
        start !== 0 ||
        state.level !== 0 ||
        state.parentType !== 'root' ||
        !/^\uFEFF?---[ \t]*$/.test(state.src.slice(0, state.eMarks[0]))
      )
        return false;
      let close = start + 1;
      while (
        close < end &&
        !/^(?:---|\.\.\.)[ \t]*$/.test(state.src.slice(state.bMarks[close], state.eMarks[close]))
      )
        close++;
      if (close === end) return false;
      if (silent) return true;
      const token = state.push('frontmatter', '', 0);
      token.content = state.src.slice(state.bMarks[1], state.bMarks[close]);
      token.map = [0, close + 1];
      token.markup = '---';
      state.line = close + 1;
      return true;
    });

  if (options.blockMath)
    md.block.ruler.before(
      'hr',
      'myeditor_math',
      (state, start, end, silent) => {
        if (
          indented(state, start) ||
          !lineText(state, start).startsWith('$$') ||
          lineText(state, start).startsWith('$$$')
        )
          return false;
        const body: string[] = [];
        for (let line = start; line < end; line++) {
          // An outdented continuation belongs to the surrounding Markdown container.
          if (line > start && !state.isEmpty(line) && state.sCount[line]! < state.blkIndent)
            return false;
          const text =
            line === start
              ? lineText(state, line).slice(2)
              : state.getLines(line, line + 1, state.blkIndent, false);
          const closing = closingMath(text, 0);
          if (closing === -2) return false;
          body.push(closing < 0 ? text : text.slice(0, closing));
          if (closing < 0) continue;
          if (silent) return true;
          const token = state.push('math_block', '', 0);
          token.content = body.join('\n');
          token.markup = '$$';
          token.map = [start, line + 1];
          state.line = line + 1;
          return true;
        }
        return false;
      },
      interrupt,
    );

  if (options.toc)
    md.block.ruler.before('reference', 'myeditor_toc', (state, start, _end, silent) => {
      if (indented(state, start) || !/^\[toc\][ \t]*$/i.test(lineText(state, start))) return false;
      // The editor's TOC is a block rule but does not interrupt an existing paragraph.
      if (silent) return true;
      const token = state.push('toc', '', 0);
      token.map = [start, start + 1];
      token.markup = lineText(state, start);
      state.line = start + 1;
      return true;
    });

  if (!formatting.strict)
    md.block.ruler.before(
      'heading',
      'myeditor_loose_heading',
      (state, start, _end, silent) => {
        const text = lineText(state, start),
          match = /^(#{1,6})(?=[^# \t]|$)/u.exec(text);
        if (indented(state, start) || !match) return false;
        if (silent) return true;
        const level = match[1]!.length;
        const content = text
          .slice(level)
          .replace(/^\p{White_Space}*/u, '')
          .replace(/\p{White_Space}+(#+)\p{White_Space}*$/u, '');
        const open = state.push('heading_open', 'h' + level, 1);
        open.markup = match[1]!;
        open.map = [start, start + 1];
        const inline = state.push('inline', '', 0);
        inline.content = content;
        inline.children = [];
        inline.map = [start, start + 1];
        state.push('heading_close', 'h' + level, -1).markup = match[1]!;
        state.line = start + 1;
        return true;
      },
      interrupt,
    );

  if (options.footnotes)
    md.block.ruler.before(
      'reference',
      'myeditor_footnote',
      (state, start, end, silent) => {
        if (indented(state, start)) return false;
        const match = /^\[\^([^\s[\]]{1,999})\]:[ \t]*/.exec(lineText(state, start));
        if (!match) return false;
        if (silent) return true;
        // Nested definitions are ordinary Markdown blocks, bounded by the parser's limit.
        const depth =
          typeof state.env.myeditorFootnoteDepth === 'number' ? state.env.myeditorFootnoteDepth : 0;
        if (depth >= md.options.maxNesting) return false;
        let next = start + 1;
        while (next < end && (state.isEmpty(next) || state.sCount[next]! >= state.blkIndent + 4))
          next++;
        let bodyEnd = next;
        while (bodyEnd > start + 1 && state.isEmpty(bodyEnd - 1)) bodyEnd--;
        const body =
          lineText(state, start).slice(match[0].length) +
          (bodyEnd > start + 1
            ? '\n' + state.getLines(start + 1, bodyEnd, state.blkIndent + 4, false)
            : '');
        const opening = state.push('footnote_definition_open', '', 1);
        opening.meta = { label: match[1]! };
        opening.map = [start, bodyEnd];
        const children: typeof state.tokens = [];
        const priorDepth = state.env.myeditorFootnoteDepth;
        state.env.myeditorFootnoteDepth = depth + 1;
        try {
          md.block.parse(body, md, state.env, children);
        } finally {
          if (priorDepth === undefined) delete state.env.myeditorFootnoteDepth;
          else state.env.myeditorFootnoteDepth = priorDepth;
        }
        opening.meta.hasContent = children.length > 0 || /[^ \t\r\n]/.test(body);
        for (const token of children) {
          token.level += opening.level + 1;
          if (token.map) token.map = [token.map[0] + start, token.map[1] + start];
          state.tokens.push(token);
        }
        state.push('footnote_definition_close', '', -1);
        state.line = next;
        return true;
      },
      interrupt,
    );
}
