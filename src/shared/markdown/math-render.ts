import { tr } from '../i18n';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';

export type MathEngine = 'katex' | 'mathjax';
export interface MathRequest {
  tex: string;
  display: boolean;
  engine: MathEngine;
}
export interface MathElement {
  tag: string;
  namespace: string;
  attributes: Array<[string, string]>;
  children: MathNode[];
}
export type MathNode = string | MathElement;
export type MathResult =
  { ok: true; nodes: MathNode[]; mathml: string } | { ok: false; error: string };
export const mathLimits = { source: 32_768, output: 2_000_000, nodes: 30_000, depth: 80 } as const;
const html = 'http://www.w3.org/1999/xhtml',
  math = 'http://www.w3.org/1998/Math/MathML',
  svg = 'http://www.w3.org/2000/svg';
const htmlTags = new Set(['span', 'mjx-container']);
const mathTags = new Set([
  'math',
  'semantics',
  'annotation',
  'mrow',
  'mi',
  'mn',
  'mo',
  'mtext',
  'mspace',
  'ms',
  'mfrac',
  'msqrt',
  'mroot',
  'mstyle',
  'merror',
  'mpadded',
  'mphantom',
  'mfenced',
  'menclose',
  'msub',
  'msup',
  'msubsup',
  'munder',
  'mover',
  'munderover',
  'mmultiscripts',
  'mprescripts',
  'none',
  'mtable',
  'mtr',
  'mtd',
  'mlabeledtr',
]);
const svgTags = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'line',
  'polygon',
  'polyline',
  'text',
  'tspan',
]);
const attributes = new Set([
  'class',
  'font-family',
  'font-size',
  'font-style',
  'font-weight',
  'text-anchor',
  'dx',
  'dy',
  'aria-hidden',
  'role',
  'xmlns',
  'display',
  'encoding',
  'mathvariant',
  'mathsize',
  'mathcolor',
  'mathbackground',
  'dir',
  'stretchy',
  'symmetric',
  'fence',
  'separator',
  'accent',
  'accentunder',
  'largeop',
  'movablelimits',
  'lspace',
  'rspace',
  'minsize',
  'maxsize',
  'form',
  'width',
  'height',
  'depth',
  'columnalign',
  'rowalign',
  'columnspacing',
  'rowspacing',
  'columnlines',
  'rowlines',
  'columnspan',
  'rowspan',
  'align',
  'notation',
  'scriptlevel',
  'displaystyle',
  'linethickness',
  'bevelled',
  'close',
  'open',
  'separators',
  'voffset',
  'x',
  'y',
  'x1',
  'x2',
  'y1',
  'y2',
  'rx',
  'ry',
  'points',
  'viewBox',
  'preserveAspectRatio',
  'd',
  'transform',
  'fill',
  'stroke',
  'stroke-width',
  'focusable',
  'data-c',
  'data-mml-node',
  'data-mjx-texclass',
  'data-mjx-container',
]);
const cssProperties = new Set([
  'height',
  'width',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'top',
  'left',
  'right',
  'bottom',
  'vertical-align',
  'margin',
  'margin-left',
  'margin-right',
  'margin-top',
  'margin-bottom',
  'padding',
  'padding-left',
  'padding-right',
  'padding-top',
  'padding-bottom',
  'border-width',
  'border-top-width',
  'border-bottom-width',
  'border-right-width',
  'border-left-width',
  'border-color',
  'border-style',
  'border-top-style',
  'border-bottom-style',
  'border-right-style',
  'border-left-style',
  'position',
  'display',
  'font-size',
  'font-family',
  'font-weight',
  'font-style',
  'line-height',
  'text-align',
  'color',
  'background-color',
  'opacity',
  'overflow',
  'white-space',
  'box-sizing',
]);
function style(value: string): string {
  return value
    .split(';')
    .flatMap((part) => {
      const match = /^\s*([a-z-]+)\s*:\s*([a-zA-Z0-9\s.,%+#()'"_-]+)\s*$/.exec(part);
      if (
        !match ||
        !cssProperties.has(match[1]) ||
        /(?:url|expression|var|attr|calc|image|behavior|binding)\s*\(/i.test(match[2])
      )
        return [];
      // Engine styles need numeric layout values and literal font/colour names only.
      if (/[()]/.test(match[2]) && !/^(?:rgb|rgba)\([0-9.,%\s]+\)$/.test(match[2])) return [];
      return [`${match[1]}:${match[2].trim()}`];
    })
    .join(';');
}
/** Convert engine output to an inert allowlisted tree, never source HTML in the live DOM. */
export function sanitizeMath(markup: string): MathNode[] {
  if (markup.length > mathLimits.output) throw new Error(tr('公式渲染结果过大'));
  let count = 0;
  function visit(node: DefaultTreeAdapterMap['childNode'], depth: number): MathNode[] {
    if (++count > mathLimits.nodes || depth > mathLimits.depth)
      throw new Error(tr('公式结构过于复杂'));
    if (node.nodeName === '#text') return [(node as DefaultTreeAdapterMap['textNode']).value];
    if (!('tagName' in node)) return [];
    const allowed =
      node.namespaceURI === html
        ? htmlTags
        : node.namespaceURI === math
          ? mathTags
          : node.namespaceURI === svg
            ? svgTags
            : undefined;
    if (!allowed?.has(node.tagName)) return [];
    const attrs: Array<[string, string]> = [];
    for (const attr of node.attrs) {
      if (attr.namespace || attr.prefix) continue;
      if (attr.name === 'style') {
        const safe = style(attr.value);
        if (safe) attrs.push(['style', safe]);
      } else if (
        attributes.has(attr.name) &&
        !Array.from(attr.value).some((character) => character.charCodeAt(0) < 32) &&
        !/(?:url\s*\(|javascript\s*:|data\s*:)/i.test(attr.value)
      )
        attrs.push([attr.name, attr.value]);
    }
    return [
      {
        tag: node.tagName,
        namespace: node.namespaceURI,
        attributes: attrs,
        children: node.childNodes.flatMap((child) => visit(child, depth + 1)),
      },
    ];
  }
  return parseFragment(markup).childNodes.flatMap((node) => visit(node, 0));
}
const escape = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!,
  );
export function mathMarkup(nodes: readonly MathNode[]): string {
  return nodes
    .map((node) =>
      typeof node === 'string'
        ? escape(node)
        : `<${node.tag}${(node.tag === 'math' || node.tag === 'svg') && !node.attributes.some(([name]) => name === 'xmlns') ? ` xmlns="${node.namespace}"` : ''}${node.attributes.map(([name, value]) => ` ${name}="${escape(value)}"`).join('')}>${mathMarkup(node.children)}</${node.tag}>`,
    )
    .join('');
}
export function mathML(nodes: readonly MathNode[]): string {
  for (const node of nodes)
    if (typeof node !== 'string') {
      if (node.namespace === math && node.tag === 'math') return mathMarkup([node]);
      const nested = mathML(node.children);
      if (nested) return nested;
    }
  return '';
}
export function mathKey(request: MathRequest): string {
  return JSON.stringify([request.engine, request.display, request.tex]);
}
