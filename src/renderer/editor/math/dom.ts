import { tr } from '../../../shared/i18n';
import type { MathNode } from '../../../shared/markdown/math-render';
export function mathPlaceholder(
  document: Document,
  tex: string,
  display: boolean,
  offset?: number,
): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = 'cm-math';
  span.contentEditable = 'false';
  span.dataset.mathTex = tex;
  span.dataset.mathDisplay = String(display);
  span.dataset.mathStatus = 'pending';
  if (offset !== undefined) span.dataset.mathRelativeFrom = String(offset);
  span.setAttribute('role', 'math');
  span.setAttribute('aria-label', tex);
  span.title = tr('公式；进入此处编辑 TeX 源码');
  const content = document.createElement('span');
  content.className = 'cm-math-content';
  content.textContent = tex;
  const number = document.createElement('span');
  number.className = 'cm-math-number';
  number.hidden = true;
  number.setAttribute('aria-hidden', 'true');
  span.append(content, number);
  return span;
}
export function mathDOM(document: Document, nodes: readonly MathNode[]): DocumentFragment {
  const fragment = document.createDocumentFragment();
  for (const node of nodes) {
    if (typeof node === 'string') fragment.append(document.createTextNode(node));
    else {
      const element = document.createElementNS(node.namespace, node.tag);
      for (const [name, value] of node.attributes) element.setAttribute(name, value);
      element.append(mathDOM(document, node.children));
      fragment.append(element);
    }
  }
  return fragment;
}
