import { tr } from '../../shared/i18n';
import { EditorSelection, Prec, type EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { referenceState } from './reference-state';
import type { StyleMark } from '../../shared/markdown/inline-types';
import { syntaxTree } from '@codemirror/language';
import { inlineNodeSemantics } from '../../shared/markdown/inline-semantics';
import { revealHeading } from './heading-navigation';
import type { SyntaxNode } from '@lezer/common';

export function linkTitle(link: Pick<StyleMark, 'href' | 'title' | 'reference'>): string {
  return [
    link.title,
    link.href,
    link.reference ? tr('Alt 点击或 Alt+Enter 跳转引用定义') : undefined,
    link.href?.startsWith('#')
      ? tr('Ctrl/Cmd 点击或 Alt+Enter 跳转标题')
      : tr('Ctrl/Cmd 点击打开链接'),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function referenceTarget(state: EditorState, label?: string): number | undefined {
  const references = state.field(referenceState, false)?.index;
  if (!references) return;
  const selected = label ?? references.useAt(state.selection.main.head)?.label;
  return selected === undefined ? undefined : references.definition(selected)?.from;
}

function reveal(view: EditorView, label?: string): boolean {
  const target = referenceTarget(view.state, label);
  if (target === undefined) return false;
  view.dispatch({
    selection: EditorSelection.cursor(target),
    scrollIntoView: true,
    userEvent: 'select.reference',
  });
  view.focus();
  return true;
}

export function linkNavigation(blocked: (view: EditorView) => boolean): Extension {
  const unavailable = (view: EditorView) =>
    view.composing || view.compositionStarted || blocked(view);
  return Prec.highest([
    EditorView.domEventHandlers({
      mousedown(event, view) {
        if (event.button !== 0 || !(event.target instanceof Element)) return false;
        const link = event.target.closest<HTMLElement>(
          '[data-reference-label], [data-preview-href]',
        );
        if (!link || !view.contentDOM.contains(link)) return false;
        if (unavailable(view) && (event.altKey || event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          return true;
        }
        if (event.altKey && link.dataset.referenceLabel !== undefined) {
          if (!reveal(view, link.dataset.referenceLabel)) return false;
        } else if ((event.ctrlKey || event.metaKey) && link.dataset.previewHref !== undefined) {
          if (link.dataset.previewHref.startsWith('#')) {
            if (!revealHeading(view, link.dataset.previewHref)) return false;
            event.preventDefault();
            return true;
          }
          let url: URL;
          try {
            url = new URL(link.dataset.previewHref);
          } catch {
            return false;
          }
          if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) return false;
          void window.desktop.openExternal(url.href);
        } else return false;
        event.preventDefault();
        return true;
      },
    }),
    keymap.of([
      {
        key: 'Alt-Enter',
        run: (view) => {
          if (unavailable(view)) return false;
          if (reveal(view)) return true;
          for (
            let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(
              view.state.selection.main.head,
              -1,
            );
            node;
            node = node.parent
          ) {
            if (node.name !== 'Link' && node.name !== 'Autolink') continue;
            const href = inlineNodeSemantics(
              view.state.doc,
              node,
              view.state.field(referenceState).index,
            )?.mark.href;
            return href?.startsWith('#') ? revealHeading(view, href) : false;
          }
          return false;
        },
      },
    ]),
  ]);
}
