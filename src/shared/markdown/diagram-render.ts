import { tr } from '../i18n';
import { parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { parse, generate, walk, type CssNode, type Declaration, type Selector } from 'css-tree';

export interface DiagramElement {
  tag: string;
  attributes: Array<[string, string]>;
  children: DiagramNode[];
}
export type DiagramNode = string | DiagramElement;
export interface DiagramSVG {
  root: DiagramElement;
  prefix: string;
}
export type DiagramResult =
  { ok: true; svg: DiagramSVG; durationMs: number; cold: boolean } | { ok: false; error: string };
export const diagramLimits = {
  source: 50_000,
  output: 4_000_000,
  nodes: 50_000,
  depth: 100,
  css: 200_000,
} as const;
const svgNamespace = 'http://www.w3.org/2000/svg';
const tags = new Set([
  'svg',
  'g',
  'defs',
  'marker',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'textPath',
  'style',
  'title',
  'desc',
  'clipPath',
  'mask',
  'linearGradient',
  'radialGradient',
  'stop',
  'symbol',
  'use',
  'pattern',
]);
const attrs = new Set([
  'id',
  'class',
  'role',
  'viewBox',
  'width',
  'height',
  'x',
  'y',
  'x1',
  'x2',
  'y1',
  'y2',
  'dx',
  'dy',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'd',
  'points',
  'transform',
  'transform-origin',
  'preserveAspectRatio',
  'fill',
  'fill-rule',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-opacity',
  'opacity',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'font-variant',
  'letter-spacing',
  'word-spacing',
  'text-anchor',
  'dominant-baseline',
  'alignment-baseline',
  'textLength',
  'lengthAdjust',
  'rotate',
  'orient',
  'refX',
  'refY',
  'markerWidth',
  'markerHeight',
  'markerUnits',
  'marker-start',
  'marker-mid',
  'marker-end',
  'clip-path',
  'clipPathUnits',
  'clip-rule',
  'mask',
  'maskUnits',
  'maskContentUnits',
  'patternUnits',
  'patternContentUnits',
  'patternTransform',
  'gradientUnits',
  'gradientTransform',
  'offset',
  'stop-color',
  'stop-opacity',
  'focusable',
  'aria-label',
  'aria-labelledby',
  'aria-describedby',
]);
const properties = new Set([
  'fill',
  'fill-rule',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-opacity',
  'opacity',
  'color',
  'background-color',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'font-variant',
  'font-variant-numeric',
  'letter-spacing',
  'word-spacing',
  'text-anchor',
  'dominant-baseline',
  'alignment-baseline',
  'text-decoration',
  'text-transform',
  'white-space',
  'overflow',
  'display',
  'visibility',
  'paint-order',
  'vector-effect',
  'shape-rendering',
  'text-rendering',
  'transform',
  'transform-origin',
  'transform-box',
  'clip-path',
  'mask',
  'marker-start',
  'marker-mid',
  'marker-end',
  'height',
  'width',
  'max-width',
  'max-height',
  'min-width',
  'min-height',
  'line-height',
  'padding',
  'margin',
  'box-sizing',
  'cursor',
  'vertical-align',
]);
const functions = new Set([
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'calc',
  'min',
  'max',
  'clamp',
  'translate',
  'translatex',
  'translatey',
  'scale',
  'scalex',
  'scaley',
  'rotate',
  'matrix',
  'var',
  'attr',
  'counter',
  'counters',
]);
function safeValue(value: CssNode, ids: ReadonlyMap<string, string>): boolean {
  let valid = true;
  walk(value, (node) => {
    if (node.type === 'Raw' || node.type === 'Atrule') valid = false;
    if (node.type === 'Function' && !functions.has(node.name.toLowerCase())) valid = false;
    if (
      (node.type === 'Dimension' || node.type === 'Number' || node.type === 'Percentage') &&
      (!Number.isFinite(Number(node.value)) || Math.abs(Number(node.value)) > 1_000_000)
    )
      valid = false;
    if (node.type === 'Url') {
      const target = node.value.startsWith('#') ? ids.get(node.value.slice(1)) : undefined;
      if (!target) valid = false;
      else node.value = '#' + target;
    }
  });
  return valid;
}
function declaration(node: Declaration, ids: ReadonlyMap<string, string>): string | undefined {
  if (!properties.has(node.property.toLowerCase()) || !safeValue(node.value, ids)) return;
  return `${node.property}:${generate(node.value)}${node.important ? '!important' : ''}`;
}
export function diagramStyle(value: string, ids: ReadonlyMap<string, string>): string {
  if (value.length > diagramLimits.css) throw new Error(tr('图表样式过大'));
  try {
    const ast = parse(value, { context: 'declarationList', parseCustomProperty: true });
    if (ast.type !== 'DeclarationList') return '';
    return ast.children
      .toArray()
      .flatMap((node) => (node.type === 'Declaration' ? (declaration(node, ids) ?? []) : []))
      .join(';');
  } catch {
    return '';
  }
}
function stylesheet(value: string, ids: ReadonlyMap<string, string>, rootId: string): string {
  if (value.length > diagramLimits.css) throw new Error(tr('图表样式过大'));
  try {
    const ast = parse(value, { context: 'stylesheet', parseCustomProperty: true });
    if (ast.type !== 'StyleSheet') return '';
    const result: string[] = [];
    for (const rule of ast.children.toArray()) {
      if (rule.type !== 'Rule' || rule.prelude.type !== 'SelectorList') continue;
      const declarations = rule.block.children
        .toArray()
        .flatMap((node) => (node.type === 'Declaration' ? (declaration(node, ids) ?? []) : []));
      if (!declarations.length) continue;
      const selectors: string[] = [];
      for (const original of rule.prelude.children.toArray()) {
        if (original.type !== 'Selector') continue;
        const selector = original as Selector;
        let valid = true;
        walk(selector, (node) => {
          if (node.type === 'Raw') valid = false;
          if (node.type === 'IdSelector') node.name = ids.get(node.name) ?? `${rootId}_missing`;
        });
        if (!valid) continue;
        const scope = parse(`:where(#${rootId},#${rootId} *)`, { context: 'selector' });
        if (scope.type !== 'Selector') continue;
        const nodes = selector.children.toArray();
        let lastCombinator = -1,
          insertion = nodes.length;
        nodes.forEach((node, index) => {
          if (node.type === 'Combinator') lastCombinator = index;
        });
        for (let index = lastCombinator + 1; index < nodes.length; index++)
          if (nodes[index]!.type === 'PseudoElementSelector') {
            insertion = index;
            break;
          }
        selector.children.fromArray([
          ...nodes.slice(0, insertion),
          ...scope.children.toArray(),
          ...nodes.slice(insertion),
        ]);
        selectors.push(generate(selector));
      }
      if (selectors.length) result.push(`${selectors.join(',')}{${declarations.join(';')}}`);
    }
    return result.join('\n');
  } catch {
    return '';
  }
}
/** Raw engine SVG never enters an editor document; it first becomes this inert data tree. */
export function sanitizeDiagram(markup: string, prefix: string): DiagramSVG {
  if (!/^[a-z][a-z0-9_]{8,80}_$/i.test(prefix)) throw new Error(tr('图表标识无效'));
  if (markup.length > diagramLimits.output) throw new Error(tr('图表输出过大'));
  const fragment = parseFragment(markup),
    roots = fragment.childNodes.filter((node) => 'tagName' in node && node.tagName === 'svg');
  if (roots.length !== 1 || !('tagName' in roots[0]!)) throw new Error(tr('图表未生成 SVG'));
  const root = roots[0] as DefaultTreeAdapterMap['element'],
    ids = new Map<string, string>();
  let count = 0;
  function collect(node: DefaultTreeAdapterMap['childNode'], depth: number): void {
    if (++count > diagramLimits.nodes || depth > diagramLimits.depth)
      throw new Error(tr('图表结构过于复杂'));
    if (!('tagName' in node) || node.namespaceURI !== svgNamespace || !tags.has(node.tagName))
      return;
    for (const attr of node.attrs)
      if (attr.name === 'id') {
        if (ids.has(attr.value)) throw new Error(tr('图表标识重复'));
        ids.set(attr.value, `${prefix}${ids.size}`);
      }
    for (const child of node.childNodes) collect(child, depth + 1);
  }
  // Reserve root id zero even when the engine omits it.
  const rootOriginal = root.attrs.find((attr) => attr.name === 'id')?.value ?? '__root__';
  if (!root.attrs.some((attr) => attr.name === 'id'))
    root.attrs.push({ name: 'id', value: rootOriginal });
  collect(root, 0);
  const rootId = ids.get(rootOriginal)!;
  function visit(node: DefaultTreeAdapterMap['childNode']): DiagramNode[] {
    if (node.nodeName === '#text') return [(node as DefaultTreeAdapterMap['textNode']).value];
    if (!('tagName' in node) || node.namespaceURI !== svgNamespace || !tags.has(node.tagName))
      return [];
    if (node.tagName === 'style') {
      const text = node.childNodes
          .filter((child) => child.nodeName === '#text')
          .map((child) => (child as DefaultTreeAdapterMap['textNode']).value)
          .join(''),
        safe = stylesheet(text, ids, rootId);
      return safe ? [{ tag: 'style', attributes: [], children: [safe] }] : [];
    }
    const attributes: Array<[string, string]> = [];
    for (const attr of node.attrs) {
      const name = attr.name,
        value = attr.value;
      if (name === 'href' && (node.tagName === 'use' || node.tagName === 'textPath')) {
        const target = value.startsWith('#') ? ids.get(value.slice(1)) : undefined;
        if (target) attributes.push(['href', '#' + target]);
        continue;
      }
      if (attr.namespace || attr.prefix) continue;
      if (name === 'style') {
        const safe = diagramStyle(value, ids);
        if (safe) attributes.push(['style', safe]);
        continue;
      }
      if (!attrs.has(name) || Array.from(value).some((char) => char.charCodeAt(0) < 32)) continue;
      if (name === 'id') {
        attributes.push([name, ids.get(value)!]);
        continue;
      }
      if (name === 'aria-labelledby' || name === 'aria-describedby') {
        const mapped = value.split(/\s+/).flatMap((id) => ids.get(id) ?? []);
        if (mapped.length) attributes.push([name, mapped.join(' ')]);
        continue;
      }
      if (/^(?:fill|stroke|clip-path|mask|marker-start|marker-mid|marker-end)$/.test(name)) {
        try {
          const ast = parse(value, { context: 'value' });
          if (safeValue(ast, ids)) attributes.push([name, generate(ast)]);
        } catch {
          /* unsupported paint */
        }
      } else if (!/(?:url\s*\(|javascript\s*:|data\s*:|https?:|file:)/i.test(value))
        attributes.push([name, value]);
    }
    return [{ tag: node.tagName, attributes, children: node.childNodes.flatMap(visit) }];
  }
  return { root: visit(root)[0] as DiagramElement, prefix };
}
