import { tr } from '../../../shared/i18n';
import type { EditorView } from '@codemirror/view';
const mounted = new WeakMap<EditorView, () => void>();
export function observeImageMount(view: EditorView, listener: () => void): () => void {
  mounted.set(view, listener);
  return () => mounted.delete(view);
}
export function imagePlaceholder(
  view: EditorView,
  source: string,
  alt: string,
  title?: string,
  width?: number,
): HTMLElement {
  const document = view.dom.ownerDocument;
  const span = document.createElement('span');
  span.className = 'cm-image';
  span.contentEditable = 'false';
  span.dataset.imageSource = source;
  span.dataset.imageAlt = alt;
  span.dataset.imageTitle = title ?? '';
  if (width) span.dataset.imageWidth = String(width);
  span.dataset.imageStatus = 'pending';
  span.textContent = alt ? tr('图片：{0}', alt) : tr('图片');
  span.title = [title, source, tr('进入此处编辑图片源码')].filter(Boolean).join(' · ');
  queueMicrotask(() => mounted.get(view)?.());
  return span;
}
