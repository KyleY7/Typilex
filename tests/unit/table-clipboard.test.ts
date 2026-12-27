import { describe, expect, it } from 'vitest';
import {
  clipboardTable,
  clipboardTableMarkdown,
  markdownCell,
  parseHtmlTable,
  parseTsvTable,
  tableClipboardLimits,
} from '../../src/renderer/editor/table-clipboard';

describe('literal Excel TSV parsing and Markdown encoding', () => {
  it.each([
    [
      'A\tB\r\nx\ty\r\n',
      [
        ['A', 'B'],
        ['x', 'y'],
      ],
    ],
    [
      '"甲\t😀"\t"line1\r\nline2"\r\n"say ""hi"""\t',
      [
        ['甲\t😀', 'line1\r\nline2'],
        ['say "hi"', ''],
      ],
    ],
    [
      'A\t\n\t\n',
      [
        ['A', ''],
        ['', ''],
      ],
    ],
    [
      'A\tB\tC\nx\t',
      [
        ['A', 'B', 'C'],
        ['x', '', ''],
      ],
    ],
    [
      'A\tB\r\n\r\n',
      [
        ['A', 'B'],
        ['', ''],
      ],
    ],
    ['\t', [['', '']]],
  ])('parses %j without discarding quoted or empty cells', (text, rows) => {
    expect(parseTsvTable(text)?.rows).toEqual(rows);
  });

  it.each(['ordinary\nparagraph', 'a,b\nc,d', '"open\tx', '"closed"oops\tx'])(
    'delegates non-TSV or malformed quoting %j intact',
    (text) => {
      expect(parseTsvTable(text)).toBeUndefined();
    },
  );

  it('escapes syntax and literal HTML, preserving significant whitespace and multiline cells', () => {
    expect(markdownCell(' a\\|b **x** `y` [z] & <br>\t\n$c$ ~=^ ')).toBe(
      '&#32;a\\\\\\|b \\*\\*x\\*\\* \\`y\\` \\[z\\] &amp; &lt;br&gt;&#9;<br>\\$c\\$ \\~\\=\\^&#32;',
    );
  });

  it('serializes a one-row clipboard as a valid table with a delimiter', () => {
    expect(clipboardTableMarkdown(parseTsvTable('A\tB')!)).toBe('| A | B |\n| --- | --- |');
  });

  it('rejects oversized rows, columns, cell counts and text before conversion', () => {
    for (const text of [
      Array(257).fill('x').join('\t'),
      Array(1001).fill('a\tb').join('\n'),
      Array(101).fill(Array(100).fill('x').join('\t')).join('\n'),
      'x'.repeat(tableClipboardLimits.textUnits) + '\ty',
    ])
      expect(clipboardTable(text).kind).toBe('error');
  });
});

describe('HTML table parsing without DOM, resource fetches, or executable output', () => {
  it('preserves leading, trailing and repeated explicit br line breaks', () => {
    expect(parseHtmlTable('<table><tr><td><br>A<br><br><br>B<br></td></tr></table>')?.rows).toEqual(
      [['\nA\n\n\nB\n']],
    );
  });
  it('decodes entities, collapses HTML spacing, retains labels and image alt, strips active content', () => {
    const html = `<meta charset=utf-8><style>bad</style><table onclick="alert(1)">
      <tr><th align=right>A &amp; 😀</th><th style="color:red;text-align:center">B</th></tr>
      <tr><td><b>bold</b> <a href="javascript:bad()">label</a><img src="https://invalid.test/image" alt="图"><script>bad()</script><svg onload="bad()"><text>bad</text></svg></td>
      <td><p>第一行</p><div>第二<br>三行</div><iframe src="https://invalid.test"></iframe></td></tr></table>`;
    expect(parseHtmlTable(html)).toEqual({
      rows: [
        ['A & 😀', 'B'],
        ['bold label图', '第一行\n\n第二\n三行'],
      ],
      alignments: ['right', 'center'],
    });
    const source = clipboardTableMarkdown(parseHtmlTable(html)!);
    expect(source).not.toMatch(/onclick|javascript|https:|bad\(|<script|<img|<svg|<iframe/);
    expect(source).toContain('| ---: | :---: |');
    expect(source).toContain('第一行<br><br>第二<br>三行');
  });

  it('flattens merged cells with contents only in the top left', () => {
    expect(
      parseHtmlTable(
        '<table><tr><th colspan=2>标题</th><th>C</th></tr><tr><td rowspan=2>A</td><td>B</td><td>C</td></tr><tr><td>D</td><td>E</td></tr></table>',
      )?.rows,
    ).toEqual([
      ['标题', '', 'C'],
      ['A', 'B', 'C'],
      ['', 'D', 'E'],
    ]);
  });

  it('limits rowspan=0 and positive rowspans to their own row group', () => {
    expect(
      parseHtmlTable(
        '<table><thead><tr><th rowspan=99>H</th><th>B</th></tr></thead><tbody><tr><td rowspan=0>A</td><td>1</td></tr><tr><td>2</td></tr></tbody><tbody><tr><td>C</td><td>D</td></tr></tbody></table>',
      )?.rows,
    ).toEqual([
      ['H', 'B'],
      ['A', '1'],
      ['', '2'],
      ['C', 'D'],
    ]);
  });

  it('handles omitted HTML closing tags, ragged rows and invalid span attributes', () => {
    expect(
      parseHtmlTable('<TABLE><TR><TH colspan=-2>A<TH>B<TR><TD rowspan=oops>x</TABLE>')?.rows,
    ).toEqual([
      ['A', 'B'],
      ['x', ''],
    ]);
  });

  it('prefers HTML merge and alignment semantics over the plain representation', () => {
    const result = clipboardTable(
      'wrong\ttext',
      '<table><tr><td colspan=2 align=left>right</td></tr></table>',
    );
    expect(result).toEqual({
      kind: 'table',
      table: { rows: [['right', '']], alignments: ['left', 'left'] },
    });
  });

  it.each([
    '<table><tr><td colspan=257>x</td></tr></table>',
    '<table><tr><td colspan=999999999999999999999>x</td></tr></table>',
    '<table><tr><td><table><tr><td>x</td></tr></table></td></tr></table>',
    '<table><tr><td>x</td></tr></table><table><tr><td>y</td></tr></table>',
    '<p>outside</p><table><tr><td>x</td></tr></table>',
    '<table><caption>Title</caption><tr><td>x</td></tr></table>',
    '<table><tr><td>A</td><td rowspan=2>B</td></tr><tr><td colspan=2>C</td></tr></table>',
  ])('rejects an unsupported/ambiguous structure rather than dropping its data: %s', (html) => {
    expect(clipboardTable('', html).kind).toBe('error');
  });

  it('does not convert a non-table fragment or a table inside a discarded template', () => {
    expect(clipboardTable('plain', '<p>plain<img src="https://invalid.test"></p>')).toEqual({
      kind: 'none',
    });
    expect(
      clipboardTable('plain', '<template><table><tr><td>x</td></tr></table></template>'),
    ).toEqual({ kind: 'none' });
  });
});
