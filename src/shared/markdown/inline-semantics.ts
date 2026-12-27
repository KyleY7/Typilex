import type { Text } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import type { InlineStyle, InlineNodeSemantics } from './inline-types';
import {
  referenceUse,
  decodeLinkText,
  hasLinkedDescendant,
  logicalReferenceText,
  type ReferenceIndex,
} from './references';

const styles: Readonly<Partial<Record<string, InlineStyle>>> = Object.freeze({
  StrongEmphasis: 'strong',
  Emphasis: 'emphasis',
  InlineCode: 'code',
  Strikethrough: 'strike',
  Link: 'link',
  LinkLabel: 'link',
  Autolink: 'link',
  URL: 'link',
  Highlight: 'highlight',
  Subscript: 'subscript',
  Superscript: 'superscript',
});
export const inlineStyleOrder: readonly InlineStyle[] = Object.freeze([
  'strong',
  'emphasis',
  'code',
  'strike',
  'link',
  'highlight',
  'subscript',
  'superscript',
  'underline',
  'keyboard',
  'comment',
]);
export function inlineStyleFor(name: string): InlineStyle | undefined {
  return Object.hasOwn(styles, name) ? styles[name] : undefined;
}
function children(node: SyntaxNode): SyntaxNode[] {
  const result: SyntaxNode[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) result.push(child);
  return result;
}
/** Source semantics shared by live preview and future export; no DOM or selection state. */
export function inlineNodeSemantics(
  doc: Text,
  node: SyntaxNode,
  references?: ReferenceIndex,
): InlineNodeSemantics | undefined {
  const style = inlineStyleFor(node.name);
  if (!style) return;
  const nodes = children(node);
  if (style === 'link') {
    if (node.name === 'URL') {
      for (let parent = node.parent; parent; parent = parent.parent)
        if (['Link', 'Autolink', 'Image', 'LinkReference'].includes(parent.name)) return;
      const raw = doc.sliceString(node.from, node.to);
      if (!raw) return;
      const href = /^www\./i.test(raw)
        ? 'http://' + raw
        : /^[^\s:@]+@[^\s@]+$/.test(raw)
          ? 'mailto:' + raw
          : raw;
      return { hidden: [], mark: { from: node.from, to: node.to, style, href } };
    }
    const marks = nodes.filter((child) => child.name === 'LinkMark');
    const url = nodes.find((child) => child.name === 'URL');
    const candidate = referenceUse(doc, node);
    if (candidate) {
      const resolved = references?.definition(candidate.label);
      if (!resolved || hasLinkedDescendant(doc, node, references)) return;
      return {
        hidden: [
          { from: node.from, to: candidate.textFrom, kind: style },
          { from: candidate.textTo, to: node.to, kind: style },
        ],
        mark: {
          from: candidate.textFrom,
          to: candidate.textTo,
          style,
          href: resolved.href,
          reference: candidate.label,
          ...(resolved.title === undefined ? {} : { title: resolved.title }),
        },
      };
    }
    if (nodes.some((child) => child.name === 'LinkLabel')) return;
    if (node.name === 'Autolink') {
      if (marks.length !== 2 || !url || url.from === url.to) return;
      const raw = doc.sliceString(url.from, url.to);
      const href = /^[^:]+@/.test(raw) ? `mailto:${raw}` : raw;
      return {
        hidden: marks.map(({ from, to }) => ({ from, to, kind: style })),
        mark: { from: url.from, to: url.to, style, href },
      };
    }
    if (marks.length !== 4) return;
    const [open, close, destinationOpen, destinationClose] = marks;
    if (
      !open ||
      !close ||
      !destinationOpen ||
      !destinationClose ||
      open.to >= close.from ||
      doc.sliceString(open.from, open.to) !== '[' ||
      doc.sliceString(close.from, close.to) !== ']' ||
      doc.sliceString(destinationOpen.from, destinationOpen.to) !== '(' ||
      doc.sliceString(destinationClose.from, destinationClose.to) !== ')'
    )
      return;
    let href = url ? doc.sliceString(url.from, url.to) : '';
    if (href.startsWith('<') && href.endsWith('>')) href = href.slice(1, -1);
    href = decodeLinkText(href);
    const title = nodes.find((child) => child.name === 'LinkTitle');
    return {
      hidden: [
        { from: node.from, to: open.to, kind: style },
        { from: close.from, to: node.to, kind: style },
      ],
      mark: {
        from: open.to,
        to: close.from,
        style,
        href,
        ...(title ? { title: decodeLinkText(logicalReferenceText(doc, title).slice(1, -1)) } : {}),
      },
    };
  }

  const markerNames: Partial<Record<InlineStyle, string>> = {
    code: 'CodeMark',
    strike: 'StrikethroughMark',
    strong: 'EmphasisMark',
    emphasis: 'EmphasisMark',
    highlight: 'HighlightMark',
    subscript: 'SubscriptMark',
    superscript: 'SuperscriptMark',
  };
  const markerName = markerNames[style];
  if (!markerName) return;
  const marks = nodes.filter((child) => child.name === markerName);
  if (marks.length !== 2) return;
  const [open, close] = marks;
  if (!open || !close || open.to >= close.from) return;
  return {
    hidden: marks.map(({ from, to }) => ({ from, to, kind: style })),
    mark: { from: open.to, to: close.from, style },
  };
}
