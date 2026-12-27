import type { Text } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import type { InlineSemanticSpan } from './inline-projection';
import type { SourceRange } from './inline-types';

export type SmartPunctuationMode = 'off' | 'input' | 'render';
export interface TypographyAtom extends SourceRange {
  text: string;
  eligible: boolean;
}
export interface TypographyEdit extends SourceRange {
  text: string;
}
const word = (text: string) => /[\p{L}\p{N}]/u.test(text);
function lastPoint(text: string): string {
  const last = text.charCodeAt(text.length - 1),
    previous = text.charCodeAt(text.length - 2);
  return last >= 0xdc00 && last <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff
    ? text.slice(-2)
    : text.slice(-1);
}
function firstPoint(text: string): string {
  const point = text.codePointAt(0);
  return point === undefined ? '' : String.fromCodePoint(point);
}
export function smartQuote(quote: string, before: string, after: string): string {
  before = lastPoint(before);
  after = firstPoint(after);
  if (quote === "'" && word(before) && word(after)) return '’';
  const opening = !before || /[\s([{<—–“‘«‹]/u.test(before);
  return quote === '"' ? (opening ? '“' : '”') : opening ? '‘' : '’';
}
export function smartPunctuationEdits(atoms: readonly TypographyAtom[]): TypographyEdit[] {
  const edits: TypographyEdit[] = [];
  let proseBefore = false;
  let previousDisplay = '';
  for (let index = 0; index < atoms.length; index++) {
    const atom = atoms[index]!;
    const hadProse = proseBefore;
    const before = previousDisplay;
    previousDisplay = lastPoint(atom.text);
    if (atom.text.trim()) proseBefore = true;
    if (!atom.eligible) continue;
    if (atom.text === '"' || atom.text === "'") {
      const text = smartQuote(atom.text, before, atoms[index + 1]?.text ?? '');
      previousDisplay = text;
      edits.push({
        from: atom.from,
        to: atom.to,
        text,
      });
      continue;
    }
    if (!/^(?:-+|\.+)$/.test(atom.text)) continue;
    const character = atom.text[0]!;
    let end = index + 1;
    let count = atom.text.length;
    while (
      end < atoms.length &&
      atoms[end]!.eligible &&
      atoms[end]!.text[0] === character &&
      /^(?:-+|\.+)$/.test(atoms[end]!.text) &&
      atoms[end - 1]!.to === atoms[end]!.from
    ) {
      count += atoms[end]!.text.length;
      end++;
    }
    const text =
      character === '.'
        ? count === 3
          ? '…'
          : undefined
        : hadProse
          ? count === 2
            ? '–'
            : count === 3
              ? '—'
              : undefined
          : undefined;
    if (text) edits.push({ from: atom.from, to: atoms[end - 1]!.to, text });
    previousDisplay = text ?? character;
    index = end - 1;
  }
  return edits;
}
const opaque = new Set([
  'InlineCode',
  'FencedCode',
  'CodeBlock',
  'BlockMath',
  'InlineMath',
  'Frontmatter',
  'HTMLBlock',
  'CommentBlock',
  'Comment',
  'HTMLTag',
  'Autolink',
  'URL',
  'LinkTitle',
  'LinkLabel',
  'FootnoteReference',
  'Emoji',
  'Entity',
  'Escape',
]);
const marks = new Set([
  'HeaderMark',
  'QuoteMark',
  'ListMark',
  'TaskMarker',
  'EmphasisMark',
  'StrikethroughMark',
  'CodeMark',
  'LinkMark',
  'HighlightMark',
  'SubscriptMark',
  'SuperscriptMark',
]);

/** Literal runs and punctuation sequences, with exact source coordinates and protected context. */
export function typographyAtoms(
  doc: Text,
  root: SyntaxNode,
  spans: readonly InlineSemanticSpan[],
): TypographyAtom[] {
  const exclusions: Array<SourceRange & { text: string; priority: number }> = [];
  const add = (range: SourceRange, text: string, priority = 0) => {
    if (range.from >= root.from && range.to <= root.to && range.from < range.to)
      exclusions.push({ from: range.from, to: range.to, text, priority });
  };
  const walk = (node: SyntaxNode): void => {
    if (opaque.has(node.name)) {
      add(node, node.name === 'HTMLTag' ? '' : '\uFFFC');
      return;
    }
    if (marks.has(node.name)) {
      add(node, '');
      return;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) walk(child);
  };
  walk(root);
  for (const span of spans) {
    if (span.mark?.style === 'code' || span.mark?.style === 'keyboard' || span.kind === 'comment')
      add(span, '\uFFFC', 2);
    for (const hidden of span.hidden) add(hidden, '', 1);
    if (span.widget)
      add(
        span,
        span.widget.kind === 'break'
          ? '\n'
          : span.widget.kind === 'math' ||
              span.widget.kind === 'footnote' ||
              span.widget.kind === 'image'
            ? '\uFFFC'
            : span.widget.text,
        3,
      );
  }
  exclusions.sort((a, b) => a.from - b.from || b.to - a.to || b.priority - a.priority);
  const result: TypographyAtom[] = [];
  const literal = (from: number, to: number) => {
    let text = doc.sliceString(from, to);
    const pending = text.lastIndexOf('<');
    if (pending >= 0 && /^<\/?[A-Za-z][\w:-]*(?:\s[^<>]*)?$/.test(text.slice(pending)))
      text = text.slice(0, pending);
    let offset = 0;
    for (const match of text.matchAll(/["']|-+|\.+/g)) {
      if (match.index > offset)
        result.push({
          from: from + offset,
          to: from + match.index,
          text: text.slice(offset, match.index),
          eligible: false,
        });
      result.push({
        from: from + match.index,
        to: from + match.index + match[0].length,
        text: match[0],
        eligible: true,
      });
      offset = match.index + match[0].length;
    }
    if (offset < text.length)
      result.push({
        from: from + offset,
        to: from + text.length,
        text: text.slice(offset),
        eligible: false,
      });
  };
  let position = root.from;
  for (const exclusion of exclusions) {
    if (exclusion.from < position) continue;
    literal(position, exclusion.from);
    for (const character of exclusion.text)
      result.push({ from: exclusion.from, to: exclusion.to, text: character, eligible: false });
    position = exclusion.to;
  }
  literal(position, root.to);
  return result;
}
