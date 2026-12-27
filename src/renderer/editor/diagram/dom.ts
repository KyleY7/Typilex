import { tr } from '../../../shared/i18n';
import type { DiagramSVG, DiagramNode } from '../../../shared/markdown/diagram-render';
export function diagramPlaceholder(
  document: Document,
  code: string,
  offset: number,
): HTMLDivElement {
  const element = document.createElement('div');
  element.className = 'cm-diagram';
  element.contentEditable = 'false';
  element.dataset.diagramCode = code;
  element.dataset.diagramRelativeFrom = String(offset);
  element.dataset.diagramStatus = 'pending';
  const content = document.createElement('div');
  content.className = 'cm-diagram-content';
  content.setAttribute('role', 'img');
  content.setAttribute('aria-label', tr('Mermaid 图表'));
  const status = document.createElement('div');
  status.className = 'cm-diagram-status';
  status.setAttribute('role', 'status');
  status.textContent = tr('图表排版中…');
  element.append(content, status);
  return element;
}
export function diagramDOM(document: Document, svg: DiagramSVG, nonce: string): SVGSVGElement {
  const prefix = 'mdw_' + crypto.randomUUID().replaceAll('-', '') + '_';
  const rewrite = (value: string): string => value.replaceAll(svg.prefix, prefix);
  function create(node: DiagramNode): Node {
    if (typeof node === 'string') return document.createTextNode(node);
    const element = document.createElementNS('http://www.w3.org/2000/svg', node.tag);
    for (const [name, value] of node.attributes) element.setAttribute(name, rewrite(value));
    if (node.tag === 'style') {
      element.setAttribute('nonce', nonce);
      element.textContent = node.children
        .map((child) => (typeof child === 'string' ? rewrite(child) : ''))
        .join('');
    } else for (const child of node.children) element.append(create(child));
    return element;
  }
  return create(svg.root) as SVGSVGElement;
}
