import { tr } from '../../shared/i18n';
import { parseFragment, type DefaultTreeAdapterTypes as Html } from 'parse5';
import type { TableAlignment } from './tables';

export const tableClipboardLimits = Object.freeze({
  textUnits: 2 * 1024 * 1024,
  rows: 1000,
  columns: 256,
  cells: 10000,
  nodes: 100000,
});

export interface ClipboardTable {
  rows: string[][];
  alignments: TableAlignment[];
}
export type TableClipboardResult =
  { kind: 'none' } | { kind: 'table'; table: ClipboardTable } | { kind: 'error'; message: string };

const ignored = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'head',
  'meta',
  'link',
  'title',
]);
const blocks = new Set(['p', 'div', 'li', 'ul', 'ol', 'pre', 'blockquote']);
const children = (node: Html.Node): Html.ChildNode[] =>
  'childNodes' in node ? node.childNodes : [];
const element = (node: Html.Node): node is Html.Element => 'tagName' in node;
const attr = (node: Html.Element, name: string): string | undefined =>
  node.attrs.find((item) => item.name === name)?.value;

function checkSize(rows: number, columns: number): void {
  if (
    rows > tableClipboardLimits.rows ||
    columns > tableClipboardLimits.columns ||
    rows * columns > tableClipboardLimits.cells
  )
    throw new Error(tr('表格过大：最多 1000 行、256 列、10000 个单元格。'));
}

function rectangular(rows: string[][], alignments: TableAlignment[] = []): ClipboardTable {
  const columns = Math.max(1, ...rows.map((row) => row.length));
  checkSize(rows.length, columns);
  return {
    rows: rows.map((row) => Array.from({ length: columns }, (_, index) => row[index] ?? '')),
    alignments: Array.from({ length: columns }, (_, index) => alignments[index] ?? null),
  };
}

/** Excel quotes a cell containing a tab, newline, or quote; doubled quotes are literal. */
export function parseTsvTable(text: string): ClipboardTable | undefined {
  if (!text.includes('\t')) return;
  if (text.length > tableClipboardLimits.textUnits)
    throw new Error(tr('粘贴表格不能超过 2 Mi UTF-16 字符。'));
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  let closed = false;
  let start = true;
  let endedRow = false;
  const cell = (): void => {
    row.push(value);
    checkSize(rows.length + 1, row.length);
    value = '';
    start = true;
    closed = false;
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    endedRow = false;
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          value += '"';
          index++;
        } else {
          quoted = false;
          closed = true;
        }
      } else value += char;
    } else if (char === '\t') cell();
    else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      cell();
      rows.push(row);
      row = [];
      endedRow = true;
    } else if (start && char === '"') {
      quoted = true;
      start = false;
    } else {
      if (closed) return; // Malformed TSV delegates to ordinary, lossless text paste.
      value += char;
      start = false;
    }
  }
  if (quoted) return;
  if (!endedRow) {
    cell();
    rows.push(row);
  }
  return rows.length ? rectangular(rows) : undefined;
}

/** A pure parse tree is never attached to a DOM or used as HTML output. */
function cellText(root: Html.Element): string {
  const output: string[] = [];
  const pending: Array<{ node: Html.Node; close?: boolean }> = [{ node: root }];
  while (pending.length) {
    const { node, close } = pending.pop()!;
    if (node.nodeName === '#text' && 'value' in node) {
      output.push(node.value.replace(/[\t\r\n\f ]+/g, ' '));
      continue;
    }
    if (!element(node) || ignored.has(node.tagName)) continue;
    if (node !== root && node.tagName === 'table')
      throw new Error(tr('嵌套 HTML 表格请分开粘贴。'));
    if (node.tagName === 'br') {
      // Explicit breaks survive trimming/collapsing of block-layout whitespace.
      output.push('\r');
      continue;
    }
    if (node.tagName === 'img') {
      output.push(attr(node, 'alt') ?? '');
      continue;
    }
    if (blocks.has(node.tagName)) output.push('\n');
    if (close) continue;
    if (blocks.has(node.tagName)) pending.push({ node, close: true });
    for (const child of [...children(node)].reverse()) pending.push({ node: child });
  }
  return output
    .join('')
    .replace(/ *([\n\r]) */g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^[ \n]+|[ \n]+$/g, '')
    .replace(/\r/g, '\n');
}

function alignment(cell: Html.Element): TableAlignment {
  const value = attr(cell, 'align')?.toLowerCase();
  if (value === 'left' || value === 'center' || value === 'right') return value;
  return (
    (/(?:^|;)\s*text-align\s*:\s*(left|center|right)\s*(?:;|$)/i
      .exec(attr(cell, 'style') ?? '')?.[1]
      ?.toLowerCase() as TableAlignment | undefined) ?? null
  );
}

function span(cell: Html.Element, name: string, remaining: number): number {
  const raw = attr(cell, name);
  if (name === 'rowspan' && raw?.trim() === '0') return remaining;
  if (!raw || !/^\s*\d+\s*$/.test(raw)) return 1;
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new Error(tr('HTML 表格的合并范围过大。'));
  if (name === 'rowspan') return Math.max(1, Math.min(value, remaining));
  if (value > tableClipboardLimits.columns) throw new Error(tr('HTML 表格的合并范围超过 256 列。'));
  return Math.max(1, value);
}

export function parseHtmlTable(html: string): ClipboardTable | undefined {
  if (!/<table(?:\s|>)/i.test(html)) return;
  if (html.length > tableClipboardLimits.textUnits)
    throw new Error(tr('粘贴表格不能超过 2 Mi UTF-16 字符。'));
  const root = parseFragment(html, { scriptingEnabled: false });
  const inventory: Html.Node[] = [root];
  let count = 0;
  while (inventory.length) {
    const node = inventory.pop()!;
    if (++count > tableClipboardLimits.nodes) throw new Error(tr('HTML 表格结构过于复杂。'));
    for (const child of children(node)) inventory.push(child);
  }
  const pending: Html.Node[] = [root];
  const tables: Html.Element[] = [];
  let surrounding = '';
  while (pending.length) {
    const node = pending.pop()!;
    if (element(node) && ignored.has(node.tagName)) continue;
    if (element(node) && node.tagName === 'table') {
      tables.push(node);
      continue;
    }
    if (node.nodeName === '#text' && 'value' in node) surrounding += node.value;
    for (const child of [...children(node)].reverse()) pending.push(child);
  }
  if (!tables.length) return;
  if (tables.length !== 1 || surrounding.trim())
    throw new Error(tr('请单独粘贴一张 HTML 表格；混合内容可使用纯文本粘贴。'));
  const groups: Html.Element[][] = [];
  const table = tables[0]!;
  for (const node of children(table)) {
    if (!element(node)) continue;
    if (node.tagName === 'caption' && cellText(node))
      throw new Error(tr('带标题的 HTML 表格请将标题和表格分开粘贴。'));
    if (['thead', 'tbody', 'tfoot'].includes(node.tagName))
      groups.push(
        children(node).filter(
          (child): child is Html.Element => element(child) && child.tagName === 'tr',
        ),
      );
  }
  const rows: string[][] = [];
  const alignments: TableAlignment[] = [];
  for (const group of groups) {
    const base = rows.length;
    checkSize(base + group.length, Math.max(1, alignments.length));
    for (let index = 0; index < group.length; index++) {
      const row = (rows[base + index] ??= []);
      let column = 0;
      for (const node of children(group[index]!)) {
        if (!element(node) || (node.tagName !== 'td' && node.tagName !== 'th')) continue;
        while (row[column] !== undefined) column++;
        const width = span(node, 'colspan', 1);
        const height = span(node, 'rowspan', group.length - index);
        checkSize(base + group.length, column + width);
        for (let down = 0; down < height; down++) {
          const target = (rows[base + index + down] ??= []);
          for (let across = 0; across < width; across++) {
            if (target[column + across] !== undefined)
              throw new Error(tr('HTML 表格含重叠的合并单元格。'));
            target[column + across] = down === 0 && across === 0 ? cellText(node) : '';
          }
        }
        for (let across = 0; across < width; across++)
          alignments[column + across] ??= alignment(node);
        column += width;
      }
    }
  }
  return rows.length ? rectangular(rows, alignments) : undefined;
}

export function clipboardTable(text: string, html = ''): TableClipboardResult {
  try {
    const table = parseHtmlTable(html) ?? parseTsvTable(text);
    return table ? { kind: 'table', table } : { kind: 'none' };
  } catch (error) {
    return {
      kind: 'error',
      message: error instanceof Error ? error.message : tr('无法转换粘贴的表格。'),
    };
  }
}

/** Cell data is literal text. Only our own br tokens become controlled line breaks. */
export function markdownCell(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  return lines
    .map((line) =>
      line
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/[\\`*_[\]~$^=|]/g, '\\$&')
        .replace(/[:@]/g, '\\$&')
        .replace(/www\./gi, (prefix) => prefix.slice(0, -1) + '\\.')
        .replace(/\t/g, '&#9;')
        .replace(/^ +| +$/g, (space) => '&#32;'.repeat(space.length)),
    )
    .join('<br>');
}

export function clipboardTableMarkdown(table: ClipboardTable): string {
  const rows = table.rows.map((row) => `| ${row.map(markdownCell).join(' | ')} |`);
  rows.splice(
    1,
    0,
    `| ${table.alignments
      .map((value) =>
        value === 'center'
          ? ':---:'
          : value === 'left'
            ? ':---'
            : value === 'right'
              ? '---:'
              : '---',
      )
      .join(' | ')} |`,
  );
  return rows.join('\n');
}
