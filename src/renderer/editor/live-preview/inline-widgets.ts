import { tr } from '../../../shared/i18n';
import { EditorView, WidgetType } from '@codemirror/view';
import type { InlineTextDecision } from './types';
import { bindFootnoteReference } from '../footnote-navigation';
import { mathPlaceholder } from '../math/dom';
import { imagePlaceholder } from '../images/dom';

class InlineTextWidget extends WidgetType {
  constructor(
    readonly decision: InlineTextDecision,
    readonly blocked: (view: EditorView) => boolean,
  ) {
    super();
  }
  override eq(other: WidgetType): boolean {
    return other instanceof InlineTextWidget && this.decision.key === other.decision.key;
  }
  override get lineBreaks(): number {
    if (this.decision.kind === 'math' || this.decision.kind === 'image') return 0;
    return (this.decision.text.match(/\r\n|\r|\n/g) ?? []).length;
  }
  override toDOM(view: EditorView): HTMLElement {
    const span = view.dom.ownerDocument.createElement('span');
    span.className = `cm-md-inline-text cm-md-inline-${this.decision.kind}`;
    span.contentEditable = 'false';
    span.dataset.inlineSourceLength = String(this.decision.to - this.decision.from);
    if (this.decision.kind === 'image' && this.decision.image)
      span.append(
        imagePlaceholder(
          view,
          this.decision.image.source,
          this.decision.text,
          this.decision.image.title,
          this.decision.image.width,
        ),
      );
    else if (this.decision.kind === 'math')
      span.append(mathPlaceholder(span.ownerDocument, this.decision.text, false));
    else if (this.decision.kind === 'footnote') {
      const button = view.dom.ownerDocument.createElement('button');
      button.type = 'button';
      button.className = 'cm-md-footnote-reference';
      button.textContent = this.decision.text;
      button.dataset.footnoteLabel = this.decision.label;
      button.setAttribute(
        'aria-label',
        tr(
          '脚注 {0}：{1}，转到定义',
          this.decision.text,
          this.decision.sourceLabel ?? this.decision.label ?? '',
        ),
      );
      button.title = tr('转到脚注定义；方向键可编辑引用源码，Alt+← 返回');
      bindFootnoteReference(button, view, () => view.posAtDOM(span, 0) + 2, this.blocked);
      span.append(button);
    } else if (this.decision.kind === 'break')
      span.append(view.dom.ownerDocument.createElement('br'));
    else span.textContent = this.decision.text;
    span.addEventListener('mousedown', (event) => {
      if (view.composing || view.compositionStarted || this.blocked(view)) {
        event.preventDefault();
        event.stopPropagation();
      }
    });
    return span;
  }
  override ignoreEvent(): boolean {
    return false;
  }
}

export function createInlineTextWidget(
  decision: InlineTextDecision,
  blocked: (view: EditorView) => boolean,
): WidgetType {
  return new InlineTextWidget(decision, blocked);
}
