import type { Delimiter, MarkdownIt, StateInline } from 'markdown-it';
import { emojiForName } from './emoji';
import type { SyntaxOptions } from './syntax-options';

function escaped(source: string, position: number): boolean {
  let count = 0;
  while (position > count && source[position - count - 1] === '\\') count++;
  return count % 2 === 1;
}

/** Independent rules on markdown-it's public inline state; no Lezer-derived nodes. */
export function installExportInline(md: MarkdownIt, options: SyntaxOptions): void {
  md.inline.ruler.before('escape', 'myeditor_hardbreak', (state, silent) => {
    if (state.src.slice(state.pos, state.pos + 2) !== '\\\n') return false;
    if (!silent) state.push('hardbreak', 'br', 0);
    state.pos += 2;
    return true;
  });
  // Container prefixes have already been removed by the block parser. Preserve
  // the remaining continuation whitespace; only a hard-break suffix is syntax.
  md.inline.ruler.at('newline', (state, silent) => {
    if (state.src[state.pos] !== '\n') return false;
    if (!silent) {
      const hard = / {2,}$/.test(state.pending);
      if (hard) state.pending = state.pending.replace(/ +$/, '');
      state.push(hard ? 'hardbreak' : 'softbreak', 'br', 0);
    }
    state.pos++;
    return true;
  });
  if (options.inlineMath)
    md.inline.ruler.before('escape', 'myeditor_math', (state, silent) => {
      const from = state.pos,
        source = state.src;
      if (
        source[from] !== '$' ||
        source[from - 1] === '$' ||
        source[from + 1] === '$' ||
        !source[from + 1] ||
        /\s/.test(source[from + 1]!)
      )
        return false;
      for (let end = from + 2; end < state.posMax; end++) {
        if (source[end] !== '$' || escaped(source, end)) continue;
        if (
          source[end + 1] === '$' ||
          source[end - 1] === '$' ||
          /\s/.test(source[end - 1]!) ||
          /[0-9]/.test(source[end + 1] ?? '')
        )
          return false;
        if (!silent) {
          const token = state.push('math_inline', '', 0);
          token.content = source.slice(from + 1, end);
          token.markup = '$';
        }
        state.pos = end + 1;
        return true;
      }
      return false;
    });

  for (const [feature, marker, tag] of [
    ['subscript', '~', 'sub'],
    ['superscript', '^', 'sup'],
  ] as const) {
    if (!options[feature]) continue;
    // Strikethrough keeps priority over the single-tilde extension.
    md.inline.ruler.after('strikethrough', 'myeditor_' + feature, (state, silent) => {
      const from = state.pos;
      if (state.src[from] !== marker || state.src[from + 1] === marker) return false;
      for (let end = from + 1; end < state.posMax; end++) {
        if (state.src[end] === marker) {
          if (!silent) {
            state.push(tag + '_open', tag, 1).markup = marker;
            const token = state.push('text', '', 0);
            // These syntaxes have literal content, with backslash escape decoding only.
            token.content = state.src.slice(from + 1, end).replace(/\\([\s\S])/g, '$1');
            state.push(tag + '_close', tag, -1).markup = marker;
          }
          state.pos = end + 1;
          return true;
        }
        if (state.src[end] === '\\') end++;
        else if (/[ \t\n\r]/.test(state.src[end]!)) break;
      }
      return false;
    });
  }

  if (options.emoji)
    md.inline.ruler.before('text', 'myeditor_emoji', (state, silent) => {
      if (state.src[state.pos] !== ':') return false;
      const match = /^:([a-zA-Z0-9_+-]{1,64}):/.exec(state.src.slice(state.pos, state.posMax));
      if (!match) return false;
      if (!silent) {
        const token = state.push('emoji', '', 0);
        token.content = emojiForName(match[1]!) ?? match[0];
        token.markup = match[0];
      }
      state.pos += match[0].length;
      return true;
    });

  if (options.highlight) {
    md.inline.ruler.before('emphasis', 'myeditor_highlight', (state, silent) => {
      const from = state.pos;
      if (
        silent ||
        !state.src.startsWith('==', from) ||
        state.src[from - 1] === '=' ||
        state.src[from + 2] === '='
      )
        return false;
      const before = state.src[from - 1],
        after = state.src[from + 2];
      state.push('text', '', 0).content = '==';
      state.delimiters.push({
        marker: 61,
        length: 0,
        token: state.tokens.length - 1,
        end: -1,
        open: !!after && !/\s/.test(after),
        close: !!before && !/\s/.test(before),
      });
      state.pos += 2;
      return true;
    });
    const resolve = (state: StateInline, delimiters: Delimiter[]) => {
      for (const delimiter of delimiters) {
        if (delimiter.marker !== 61 || delimiter.end < 0) continue;
        const closing = delimiters[delimiter.end]!;
        for (const [index, nesting] of [
          [delimiter.token, 1],
          [closing.token, -1],
        ] as const) {
          const token = state.tokens[index]!;
          token.type = nesting === 1 ? 'mark_open' : 'mark_close';
          token.tag = 'mark';
          token.nesting = nesting;
          token.content = '';
          token.markup = '==';
        }
      }
    };
    md.inline.ruler2.after('balance_pairs', 'myeditor_highlight', (state) => {
      resolve(state, state.delimiters);
      for (const meta of state.tokens_meta) if (meta?.delimiters) resolve(state, meta.delimiters);
    });
  }
}
