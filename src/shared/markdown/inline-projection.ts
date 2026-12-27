import type { Text } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { decodeHTMLStrict } from 'entities';
import { inlineNodeSemantics, inlineStyleFor } from './inline-semantics';
import type { ReferenceIndex } from './references';
import type { FootnoteIndex } from './footnotes';
import { mathSource } from './math-source';
import { emojiForName } from './emoji';
import { imageSource } from './image-source';
import { htmlImage } from './image-markup';
import {
  typographyAtoms,
  smartPunctuationEdits,
  type SmartPunctuationMode,
} from './smart-punctuation';
import { defaultFormattingOptions, type FormattingOptions } from './formatting-options';
import { paragraphSoftBreaks } from './paragraph-layout';
import { codeSpanSource } from './code-span-source';
import type {
  SourceRange,
  HiddenRange,
  InlineStyle,
  StyleMark,
  InlineTextDecision,
  InlineProjection,
} from './inline-types';

export interface InlineSemanticSpan extends SourceRange {
  kind:
    | 'markdown'
    | 'html'
    | 'comment'
    | 'entity'
    | 'escape'
    | 'break'
    | 'softbreak'
    | 'code-space'
    | 'footnote'
    | 'math'
    | 'emoji'
    | 'typography'
    | 'image';
  hidden: HiddenRange[];
  mark?: StyleMark;
  widget?: InlineTextDecision;
}

const htmlStyles: Readonly<Partial<Record<string, InlineStyle>>> = Object.freeze({
  u: 'underline',
  ins: 'underline',
  sub: 'subscript',
  sup: 'superscript',
  kbd: 'keyboard',
  mark: 'highlight',
  strong: 'strong',
  b: 'strong',
  em: 'emphasis',
  i: 'emphasis',
  del: 'strike',
  s: 'strike',
  code: 'code',
});
const protectedBlocks = new Set([
  'FencedCode',
  'CodeBlock',
  'BlockMath',
  'Table',
  'Image',
  'LinkReference',
]);
const section = (name: string): boolean =>
  name === 'Paragraph' ||
  name === 'Task' ||
  name === 'TableCell' ||
  /^(?:ATX|Setext)Heading[1-6]$/.test(name);

export function inlineRangeActive(range: SourceRange, selections: readonly SourceRange[]): boolean {
  return selections.some((selected) =>
    selected.from === selected.to
      ? selected.from >= range.from && selected.from <= range.to
      : selected.from < range.to && selected.to > range.from,
  );
}

/** Only comment blocks enter projection. All other HTML blocks stay literal source. */
export function isCommentBlock(doc: Text, node: SyntaxNode): boolean {
  return (
    (node.name === 'HTMLBlock' || node.name === 'CommentBlock') &&
    doc.sliceString(node.from, Math.min(node.to, node.from + 4)) === '<!--'
  );
}

function comment(doc: Text, from: number, to: number): InlineSemanticSpan | undefined {
  if (
    to - from <= 7 ||
    doc.sliceString(from, from + 4) !== '<!--' ||
    doc.sliceString(to - 3, to) !== '-->'
  )
    return;
  return {
    from,
    to,
    kind: 'comment',
    hidden: [
      { from, to: from + 4, kind: 'comment' },
      { from: to - 3, to, kind: 'comment' },
    ],
    mark: { from: from + 4, to: to - 3, style: 'comment' },
  };
}

function textSpan(
  doc: Text,
  node: SyntaxNode,
  kind: 'entity' | 'break' | 'softbreak' | 'emoji',
  text: string,
): InlineSemanticSpan {
  const raw = doc.sliceString(node.from, node.to);
  return {
    from: node.from,
    to: node.to,
    kind,
    hidden: [],
    widget: {
      from: node.from,
      to: node.to,
      kind,
      text,
      key: JSON.stringify([kind, raw, text]),
    },
  };
}

/** Pure source interpretation: never parse/attach HTML or copy attributes into a DOM. */
export function inlineSemanticSpans(
  doc: Text,
  root: SyntaxNode,
  parsedTo = doc.length,
  references?: ReferenceIndex,
  footnotes?: FootnoteIndex,
  typography: SmartPunctuationMode = 'off',
  formatting: Readonly<FormattingOptions> = defaultFormattingOptions,
): InlineSemanticSpan[] {
  const spans: InlineSemanticSpan[] = [];
  const sections: SyntaxNode[] = [];
  const complete = (node: SourceRange): boolean =>
    node.from >= 0 && node.to <= Math.min(parsedTo, doc.length);
  const visitImage = (node: SyntaxNode) => {
    if (node.to - node.from > 65536) return false;
    const raw = doc.sliceString(node.from, node.to),
      image = htmlImage(raw);
    if (!image) return false;
    const { from, to } = node,
      { alt, ...resource } = image;
    spans.push({
      from,
      to,
      kind: 'image',
      hidden: [],
      widget: {
        from,
        to,
        kind: 'image',
        text: alt,
        image: resource,
        key: JSON.stringify(['image', raw, alt, resource]),
      },
    });
    return true;
  };
  const processSection = (container: SyntaxNode): void => {
    sections.push(container);
    const tags: SyntaxNode[] = [];
    const visit = (node: SyntaxNode): void => {
      if (complete(node) && node.name === 'Image') {
        const image = imageSource(doc, node, references);
        if (image) {
          const { from, to, alt, ...resource } = image;
          spans.push({
            from,
            to,
            kind: 'image',
            hidden: [],
            widget: {
              from,
              to,
              kind: 'image',
              text: alt,
              image: resource,
              key: JSON.stringify(['image', doc.sliceString(from, to), alt, resource]),
            },
          });
        }
        return;
      }
      if (!complete(node) || (protectedBlocks.has(node.name) && node !== container)) return;
      if (node.name === 'InlineMath') {
        const source = mathSource(doc, node);
        if (source)
          spans.push({
            from: node.from,
            to: node.to,
            kind: 'math',
            hidden: [],
            widget: {
              from: node.from,
              to: node.to,
              kind: 'math',
              text: source.tex,
              key: JSON.stringify(['math', source.tex]),
            },
          });
        return;
      }
      if (node.name === 'FootnoteReference') {
        const resolved = footnotes?.referenceAt(node.from);
        if (resolved && resolved.use.from === node.from && resolved.use.to === node.to) {
          const text = String(resolved.note.number),
            { label, sourceLabel } = resolved.use;
          spans.push({
            from: node.from,
            to: node.to,
            kind: 'footnote',
            hidden: [],
            widget: {
              from: node.from,
              to: node.to,
              kind: 'footnote',
              text,
              label,
              sourceLabel,
              key: JSON.stringify([
                'footnote',
                doc.sliceString(node.from, node.to),
                text,
                label,
                sourceLabel,
              ]),
            },
          });
        }
        return;
      }
      if (node.name === 'HTMLBlock' || node.name === 'CommentBlock') {
        visitBlock(node);
        return;
      }
      if (node.name === 'Comment') {
        const semantic = comment(doc, node.from, node.to);
        if (semantic) spans.push(semantic);
        return;
      }
      if (node.name === 'HardBreak') {
        spans.push(textSpan(doc, node, 'break', '\n'));
        return;
      }
      if (node.name === 'HTMLTag') {
        if (visitImage(node)) return;
        tags.push(node);
        return;
      }
      if (node.name === 'Entity') {
        const raw = doc.sliceString(node.from, node.to);
        const decoded = decodeHTMLStrict(raw);
        if (decoded !== raw) spans.push(textSpan(doc, node, 'entity', decoded));
        return;
      }
      if (node.name === 'Emoji') {
        const name = doc.sliceString(node.from + 1, node.to - 1);
        const emoji = emojiForName(name);
        if (emoji) spans.push(textSpan(doc, node, 'emoji', emoji));
        return;
      }
      if (node.name === 'Escape') {
        if (node.to > node.from + 1)
          spans.push({
            from: node.from,
            to: node.to,
            kind: 'escape',
            hidden: [{ from: node.from, to: node.from + 1, kind: 'escape' }],
          });
        return;
      }
      const style = inlineStyleFor(node.name);
      if (style) {
        const semantic = inlineNodeSemantics(doc, node, references);
        if (!semantic) {
          if (node.name === 'Link')
            for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
          return;
        }
        spans.push({ from: node.from, to: node.to, kind: 'markdown', ...semantic });
        if (style === 'code') {
          const code = codeSpanSource(doc, node);
          if (code)
            for (const edit of code.edits) {
              if (!edit.text) semantic.hidden.push({ ...edit, kind: 'code' });
              else
                spans.push({
                  from: edit.from,
                  to: edit.to,
                  kind: 'code-space',
                  hidden: [],
                  widget: {
                    ...edit,
                    kind: 'code-space',
                    key: JSON.stringify([
                      'code-space',
                      doc.sliceString(edit.from, edit.to),
                      edit.text,
                    ]),
                  },
                });
            }
        }
        if (style === 'code' || node.name === 'Autolink') return;
        if (style === 'link') {
          for (let child = node.firstChild; child; child = child.nextSibling)
            if (child.name !== 'LinkLabel') visit(child);
          return;
        }
      }
      for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
    };
    visit(container);
    const stack: Array<{ name: string; node: SyntaxNode; style: InlineStyle }> = [];
    for (const node of tags) {
      const raw = doc.sliceString(node.from, node.to);
      if (raw.startsWith('<!--')) {
        const semantic = comment(doc, node.from, node.to);
        if (semantic) spans.push(semantic);
        continue;
      }
      const match = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)(?=[\s/>])[\s\S]*>$/.exec(raw);
      if (!match) continue;
      const name = match[2]!.toLowerCase();
      const closing = !!match[1];
      if (name === 'br' && !closing) {
        if (formatting.renderHtmlBreaks) spans.push(textSpan(doc, node, 'break', '\n'));
        continue;
      }
      const style = Object.hasOwn(htmlStyles, name) ? htmlStyles[name] : undefined;
      if (!style) continue;
      if (!closing) {
        if (!/\/\s*>$/.test(raw)) stack.push({ name, node, style });
        continue;
      }
      const open = stack.at(-1);
      if (!open || open.name !== name) {
        stack.length = 0;
        continue;
      }
      stack.pop();
      if (open.node.to === node.from) continue;
      spans.push({
        from: open.node.from,
        to: node.to,
        kind: 'html',
        hidden: [
          { from: open.node.from, to: open.node.to, kind: style },
          { from: node.from, to: node.to, kind: style },
        ],
        mark: { from: open.node.to, to: node.from, style },
      });
    }
    if (!formatting.preserveSingleNewline)
      for (const range of paragraphSoftBreaks(doc, container, spans))
        spans.push({
          ...range,
          kind: 'softbreak',
          hidden: [],
          widget: { ...range, kind: 'softbreak', text: ' ', key: 'softbreak:space' },
        });
  };
  const visitBlock = (node: SyntaxNode): void => {
    if (complete(node) && node.name === 'HTMLBlock' && visitImage(node)) return;
    if (!complete(node) || !isCommentBlock(doc, node)) return;
    const raw = doc.sliceString(node.from, node.to);
    let offset = 0;
    while (raw.startsWith('<!--', offset)) {
      const end = raw.indexOf('-->', offset + 4);
      if (end < 0) break;
      const semantic = comment(doc, node.from + offset, node.from + end + 3);
      if (semantic) spans.push(semantic);
      offset = end + 3;
      while (offset < raw.length && /[ \t\n]/.test(raw[offset]!)) offset++;
    }
  };
  const visit = (node: SyntaxNode): void => {
    if (!complete(node) && node.name !== 'Document') return;
    if (node.name === 'HTMLBlock' || node.name === 'CommentBlock') {
      visitBlock(node);
      return;
    }
    if (
      section(node.name) ||
      node.name === 'HTMLTag' ||
      node.name === 'Comment' ||
      node.name === 'Entity' ||
      node.name === 'Escape' ||
      node.name === 'FootnoteReference' ||
      node.name === 'InlineMath' ||
      node.name === 'Image' ||
      inlineStyleFor(node.name)
    ) {
      processSection(node);
      return;
    }
    if (protectedBlocks.has(node.name)) return;
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
  };
  visit(root);
  if (typography === 'render')
    for (const section of sections) {
      for (const edit of smartPunctuationEdits(typographyAtoms(doc, section, spans)))
        spans.push({
          ...edit,
          kind: 'typography',
          hidden: [],
          widget: {
            ...edit,
            kind: 'typography',
            key: JSON.stringify(['typography', doc.sliceString(edit.from, edit.to), edit.text]),
          },
        });
    }
  return spans.sort((a, b) => a.from - b.from || b.to - a.to || a.kind.localeCompare(b.kind));
}

/** Active parents expose their entire source, including nested semantic fragments. */
export function inlineSemanticGroups(
  spans: readonly InlineSemanticSpan[],
): Array<SourceRange & { spans: InlineSemanticSpan[] }> {
  const groups: Array<SourceRange & { spans: InlineSemanticSpan[] }> = [];
  for (const span of [...spans].sort((a, b) => a.from - b.from || b.to - a.to)) {
    const group = groups.at(-1);
    if (group && span.from < group.to) {
      group.to = Math.max(group.to, span.to);
      group.spans.push(span);
    } else groups.push({ from: span.from, to: span.to, spans: [span] });
  }
  return groups;
}

export function inlinePresentationUnchanged(
  spans: readonly InlineSemanticSpan[],
  before: readonly SourceRange[],
  after: readonly SourceRange[],
): boolean {
  return inlineSemanticGroups(spans).every(
    (group) => inlineRangeActive(group, before) === inlineRangeActive(group, after),
  );
}

export function projectInline(
  spans: readonly InlineSemanticSpan[],
  selections: readonly SourceRange[] = [],
): InlineProjection {
  const result: InlineProjection = { hiddenRanges: [], styleMarks: [], inlineWidgets: [] };
  for (const group of inlineSemanticGroups(spans)) {
    if (inlineRangeActive(group, selections)) continue;
    for (const span of group.spans) {
      result.hiddenRanges.push(...span.hidden);
      if (span.mark) result.styleMarks.push(span.mark);
      if (span.widget) result.inlineWidgets.push(span.widget);
    }
  }
  result.hiddenRanges.sort(
    (a, b) => a.from - b.from || a.to - b.to || a.kind.localeCompare(b.kind),
  );
  result.styleMarks.sort(
    (a, b) => a.from - b.from || a.to - b.to || a.style.localeCompare(b.style),
  );
  result.inlineWidgets.sort((a, b) => a.from - b.from || a.to - b.to);
  return result;
}
