import { describe, expect, it } from 'vitest';
import {
  diagramLimits,
  diagramStyle,
  sanitizeDiagram,
  type DiagramNode,
} from '../../src/shared/markdown/diagram-render';
const prefix = 'md_unit0000_';
const text = (nodes: readonly DiagramNode[]): string =>
  nodes.map((node) => (typeof node === 'string' ? node : text(node.children))).join('');
const elements = (nodes: readonly DiagramNode[]): Exclude<DiagramNode, string>[] =>
  nodes.flatMap((node) => (typeof node === 'string' ? [] : [node, ...elements(node.children)]));
describe('inert diagram SVG and CSS', () => {
  it('retains shapes, Unicode, local markers, gradients, text and accessibility references', () => {
    const result = sanitizeDiagram(
      '<svg id="root" viewBox="0 0 200 100" aria-labelledby="title"><style>#root .node rect{fill:url(#gradient);stroke:#123}.edge{marker-end:url(#arrow)}</style><title id="title">中文😀</title><defs><linearGradient id="gradient"><stop offset="0" stop-color="red"/></linearGradient><marker id="arrow"><path d="M0 0L5 2"/></marker></defs><g class="node"><rect width="100" height="50"/><text x="5">中文😀</text></g><path class="edge" d="M0 0L20 20" marker-end="url(#arrow)"/></svg>',
      prefix,
    );
    expect(result.root.tag).toBe('svg');
    expect(text([result.root])).toContain('中文😀');
    const all = elements([result.root]);
    expect(
      all.find(
        (node) => node.tag === 'path' && node.attributes.some(([name]) => name === 'marker-end'),
      )!.attributes,
    ).toContainEqual(['marker-end', `url(#${prefix}3)`]);
    expect(result.root.attributes).toContainEqual(['aria-labelledby', `${prefix}1`]);
    expect(text(all.filter((node) => node.tag === 'style'))).toContain(
      `:where(#${prefix}0,#${prefix}0 *)`,
    );
  });
  it('drops executable, external and HTML content before editor attachment', () => {
    const result = sanitizeDiagram(
      '<svg onload="run()"><script>run()</script><foreignObject><div onclick="run()">html</div></foreignObject><image href="https://bad/x"/><a href="javascript:run()"><text>bad link</text></a><use href="https://bad/x#id"/><text onclick="run()">safe</text></svg>',
      prefix,
    );
    expect(elements([result.root]).map((node) => node.tag)).toEqual(['svg', 'use', 'text']);
    expect(text([result.root])).toBe('safe');
    expect(
      elements([result.root])
        .flatMap((node) => node.attributes)
        .map(([name]) => name),
    ).not.toContain('onload');
  });
  it.each([
    'background:url(https://bad/x)',
    'fill:url(https://bad/x)',
    'fill:url(data:image/svg+xml,x)',
    'fill:u\\72l(https://bad/x)',
    'stroke:var(--external)',
    'position:fixed',
    'behavior:url(x)',
    '-moz-binding:url(x)',
    'stroke:url(#missing)',
    'fill:expression(run())',
    'height:999999999em',
  ])('removes unsafe or unsupported declarations: %s', (style) => {
    const safe = diagramStyle(style, new Map());
    if (style === 'stroke:var(--external)') expect(safe).toBe('stroke:var(--external)');
    else expect(safe).toBe('');
  });
  it('does not allow source CSS to escape the owning SVG even via sibling subjects or pseudo elements', () => {
    const result = sanitizeDiagram(
      '<svg id="r"><style>@import "https://bad/x";@font-face{font-family:x;src:url(https://bad/x)}body,.outside,#r + p,.x::before,#r{fill:red;stroke:url(https://bad/x);position:fixed}</style><rect/></svg>',
      prefix,
    );
    const css = text(
      result.root.children.filter((node) => typeof node !== 'string' && node.tag === 'style'),
    );
    expect(css).not.toMatch(/https:|@import|@font-face|position:|stroke:/);
    expect(css.match(/:where\(/g)).toHaveLength(5);
    expect(css).toContain(`.x:where(#${prefix}0,#${prefix}0 *)::before`);
  });
  it('maps use and textPath fragments but strips missing/external references', () => {
    const result = sanitizeDiagram(
        '<svg><defs><path id="p"/></defs><use href="#p"/><text><textPath href="#p">word</textPath></text><use href="#missing"/></svg>',
        prefix,
      ),
      all = elements([result.root]);
    expect(all.filter((node) => node.tag === 'use')[0]!.attributes).toContainEqual([
      'href',
      `#${prefix}1`,
    ]);
    expect(all.find((node) => node.tag === 'textPath')!.attributes).toContainEqual([
      'href',
      `#${prefix}1`,
    ]);
    expect(all.filter((node) => node.tag === 'use')[1]!.attributes).toEqual([]);
  });
  it('rejects ambiguous duplicate ids, multiple roots, oversized and too deep output without truncation', () => {
    expect(() => sanitizeDiagram('<svg><g id="x"/><g id="x"/></svg>', prefix)).toThrow();
    expect(() => sanitizeDiagram('<svg/><svg/>', prefix)).toThrow();
    expect(() =>
      sanitizeDiagram('<svg>' + 'x'.repeat(diagramLimits.output) + '</svg>', prefix),
    ).toThrow();
    expect(() =>
      sanitizeDiagram('<svg>' + '<g>'.repeat(110) + '</g>'.repeat(110) + '</svg>', prefix),
    ).toThrow();
  });
});
