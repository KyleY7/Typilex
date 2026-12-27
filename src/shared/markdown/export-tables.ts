import type { MarkdownIt } from 'markdown-it';

/** GFM's rare `- | -` ambiguity; regular tables continue through upstream rules. */
function cells(source: string): string[] {
  const result: string[] = [];
  let from = 0;
  for (let at = 0; at < source.length; at++) {
    if (source[at] === '\\') {
      at++;
      continue;
    }
    if (source[at] !== '|') continue;
    result.push(source.slice(from, at));
    from = at + 1;
  }
  result.push(source.slice(from));
  if (/^[ \t]*$/.test(result[0] ?? '')) result.shift();
  if (/^[ \t]*$/.test(result.at(-1) ?? '')) result.pop();
  return result.map((cell) =>
    cell
      .replace(/^[ \t]+|[ \t]+$/g, '')
      .replace(/(\\+)\|/g, (raw: string, slash: string) =>
        slash.length % 2 ? slash.slice(1) + '|' : raw,
      ),
  );
}

function hasPipe(source: string): boolean {
  for (let position = 0; position < source.length; position++) {
    if (source[position] === '\\') position++;
    else if (source[position] === '|') return true;
  }
  return false;
}

export function installExportTableRepair(md: MarkdownIt): void {
  md.block.ruler.before(
    'table',
    'myeditor_short_table',
    (state, start, end, silent) => {
      const line = (at: number) =>
        state.src.slice(state.bMarks[at]! + state.tShift[at]!, state.eMarks[at]);
      if (
        start + 1 >= end ||
        state.sCount[start]! - state.blkIndent >= 4 ||
        state.sCount[start + 1]! < state.blkIndent ||
        state.sCount[start + 1]! - state.blkIndent >= 4 ||
        !/^-\s+\|/.test(line(start + 1)) ||
        !hasPipe(line(start))
      )
        return false;
      const header = cells(line(start)),
        separators = cells(line(start + 1));
      if (
        !header.length ||
        header.length !== separators.length ||
        !separators.every((cell) => /^:?-+:?$/.test(cell))
      )
        return false;
      if (silent) return true;
      const stopRules = md.block.ruler.getRules('blockquote');
      const open = state.push('table_open', 'table', 1);
      const tableMap: [number, number] = [start, start + 2];
      open.map = tableMap;
      const row = (values: string[], at: number, tag: 'th' | 'td') => {
        state.push('tr_open', 'tr', 1).map = [at, at + 1];
        for (let index = 0; index < header.length; index++) {
          const token = state.push(tag + '_open', tag, 1),
            delimiter = separators[index]!;
          const alignment = delimiter.endsWith(':')
            ? delimiter.startsWith(':')
              ? 'center'
              : 'right'
            : delimiter.startsWith(':')
              ? 'left'
              : undefined;
          if (alignment) token.attrSet('style', 'text-align:' + alignment);
          const inline = state.push('inline', '', 0);
          inline.children = [];
          inline.content = values[index] ?? '';
          inline.map = [at, at + 1];
          state.push(tag + '_close', tag, -1);
        }
        state.push('tr_close', 'tr', -1);
      };
      state.push('thead_open', 'thead', 1);
      row(header, start, 'th');
      state.push('thead_close', 'thead', -1);
      let next = start + 2,
        body = false;
      for (; next < end; next++) {
        if (
          state.isEmpty(next) ||
          state.sCount[next]! < state.blkIndent ||
          stopRules.some((rule) => rule(state, next, end, true))
        )
          break;
        if (!body) {
          state.push('tbody_open', 'tbody', 1);
          body = true;
        }
        if ((next - start) * header.length > 65536)
          throw new RangeError('Export table exceeds cell limit');
        row(cells(line(next)), next, 'td');
      }
      if (body) state.push('tbody_close', 'tbody', -1);
      state.push('table_close', 'table', -1);
      tableMap[1] = next;
      state.line = next;
      return true;
    },
    { alt: ['paragraph', 'reference'] },
  );
}
