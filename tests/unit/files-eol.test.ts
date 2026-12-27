import { describe, expect, it } from 'vitest';
import { parseLineEndings, serializeLineEndings } from '../../src/shared/eol';

describe('file newline model', () => {
  it.each(['', 'no trailing newline', 'a\nb\n', 'a\r\nb\r\n', 'a\rb\r', '😀\r\n中\nlast\rend'])(
    'round trips %j without normalizing disk bytes',
    (source) => {
      const parsed = parseLineEndings(source);
      expect(parsed.text).not.toContain('\r');
      expect(serializeLineEndings(parsed.text, parsed.newlines, parsed.defaultLineEnding)).toBe(
        source,
      );
    },
  );

  it('records UTF-16 offsets and the dominant ending', () => {
    expect(parseLineEndings('😀\r\na\nb\r\n')).toEqual({
      text: '😀\na\nb\n',
      newlines: [
        { offset: 2, ending: 'CRLF' },
        { offset: 4, ending: 'LF' },
        { offset: 6, ending: 'CRLF' },
      ],
      defaultLineEnding: 'CRLF',
    });
  });

  it('uses the document default only for newly inserted, unmapped newlines', () => {
    expect(serializeLineEndings('first\nnew\nlast', [{ offset: 5, ending: 'LF' }], 'CRLF')).toBe(
      'first\nnew\r\nlast',
    );
  });

  it('rejects stale, duplicate and unordered newline offsets', () => {
    for (const entries of [
      [{ offset: 0, ending: 'LF' as const }],
      [
        { offset: 1, ending: 'LF' as const },
        { offset: 1, ending: 'CRLF' as const },
      ],
      [
        { offset: 3, ending: 'LF' as const },
        { offset: 1, ending: 'LF' as const },
      ],
    ]) {
      expect(() => serializeLineEndings('a\nb\n', entries, 'LF')).toThrow(/换行位置/);
    }
  });

  it('rejects raw CR in the editor document', () => {
    expect(() => serializeLineEndings('raw\r\n', [], 'LF')).toThrow(/内部必须使用 LF/);
  });
});
