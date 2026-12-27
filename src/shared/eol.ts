import { tr } from './i18n';
import { DocumentError, type LineEnding, type NewlineEntry } from './contracts';

export interface ParsedLineEndings {
  text: string;
  newlines: NewlineEntry[];
  defaultLineEnding: LineEnding;
}

const endings: Readonly<Record<LineEnding, string>> = { LF: '\n', CRLF: '\r\n', CR: '\r' };

export function isLineEnding(value: unknown): value is LineEnding {
  return value === 'LF' || value === 'CRLF' || value === 'CR';
}

/** Convert disk newlines to CM's LF document while preserving every original boundary. */
export function parseLineEndings(source: string): ParsedLineEndings {
  const newlines: NewlineEntry[] = [];
  const counts: Record<LineEnding, number> = { LF: 0, CRLF: 0, CR: 0 };
  const chunks: string[] = [];
  let cursor = 0;
  let logicalOffset = 0;
  let defaultLineEnding: LineEnding = 'LF';
  let maximum = 0;
  for (const match of source.matchAll(/\r\n|\r|\n/g)) {
    const preceding = source.slice(cursor, match.index);
    const ending: LineEnding = match[0] === '\r\n' ? 'CRLF' : match[0] === '\r' ? 'CR' : 'LF';
    chunks.push(preceding, '\n');
    logicalOffset += preceding.length;
    newlines.push({ offset: logicalOffset, ending });
    logicalOffset += 1;
    counts[ending] += 1;
    if (counts[ending] > maximum) {
      maximum = counts[ending];
      defaultLineEnding = ending;
    }
    cursor = match.index + match[0].length;
  }
  chunks.push(source.slice(cursor));
  return { text: chunks.join(''), newlines, defaultLineEnding };
}

/** Unmapped newly inserted LFs use the chosen document default. Offsets are UTF-16. */
export function serializeLineEndings(
  text: string,
  newlines: readonly NewlineEntry[],
  defaultLineEnding: LineEnding,
): string {
  if (!isLineEnding(defaultLineEnding) || text.includes('\r')) {
    throw new DocumentError('INVALID_DOCUMENT', tr('文档内部必须使用 LF 换行。'));
  }
  let previous = -1;
  for (const entry of newlines) {
    if (
      !Number.isSafeInteger(entry.offset) ||
      entry.offset <= previous ||
      text[entry.offset] !== '\n' ||
      !isLineEnding(entry.ending)
    ) {
      throw new DocumentError('INVALID_NEWLINE_MAP', tr('换行位置记录无效，请重试保存。'));
    }
    previous = entry.offset;
  }
  const chunks: string[] = [];
  let cursor = 0;
  let index = 0;
  for (
    let position = text.indexOf('\n');
    position !== -1;
    position = text.indexOf('\n', position + 1)
  ) {
    const entry = newlines[index];
    const ending = entry?.offset === position ? entry.ending : defaultLineEnding;
    if (entry?.offset === position) index += 1;
    chunks.push(text.slice(cursor, position), endings[ending]);
    cursor = position + 1;
  }
  chunks.push(text.slice(cursor));
  return chunks.join('');
}
