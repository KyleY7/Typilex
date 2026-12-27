import { tr } from '../../shared/i18n';
import { Prec, type EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { semanticHtml } from '../../shared/markdown/export-html';
import { formattingOptions } from './formatting-options';
import { syntaxOptions } from './syntax-options';
import { smartPunctuationMode } from './input-options';

type Format = 'copyRich' | 'copyMarkdown' | 'copyHtml';
function officeFragment(html: string) {
  const sizes = [22, 18, 16, 14, 12, 11];
  const styled = html
    .replace(
      /<h([1-6])([^>]*)>/g,
      (_, level, attrs) =>
        '<h' +
        level +
        attrs +
        ' style="mso-outline-level:' +
        level +
        ';font-size:' +
        sizes[Number(level) - 1] +
        'pt;font-weight:bold"><span style="font-size:' +
        sizes[Number(level) - 1] +
        'pt;font-weight:bold">',
    )
    .replace(/<\/h([1-6])>/g, '</span></h$1>')
    .replace(/<(td|th)([^>]*)>/g, (tag, name, attrs) =>
      tag.startsWith('<thead')
        ? tag
        : '<' + name + attrs + ' style="border:1pt solid #888;padding:4pt 8pt">',
    );
  return (
    '<div data-typilex="markdown">' +
    styled.replaceAll('<table border="1">', '<table border="1" style="border-collapse:collapse">') +
    '</div>'
  );
}
export function selectedMarkdown(state: EditorState): string {
  const selected = state.selection.ranges.filter((r) => !r.empty);
  if (selected.length)
    return selected.map((r) => state.sliceDoc(r.from, r.to)).join(state.lineBreak);
  const lines = new Set(state.selection.ranges.map((r) => state.doc.lineAt(r.head).number));
  return Array.from(lines, (n) => state.doc.line(n).text).join(state.lineBreak);
}

export function preference(): Format {
  try {
    if (localStorage.getItem('typilex.copy') === 'copyMarkdown') return 'copyMarkdown';
  } catch {
    /* Default on unavailable profile. */
  }
  return 'copyRich';
}
export function documentCopy(
  composing: (state: EditorState) => boolean,
  report: (message: string) => void,
) {
  let requested: Format | undefined;
  return {
    extension: Prec.highest(
      EditorView.domEventHandlers({
        copy(event, view) {
          const { state } = view;
          const mode = requested ?? preference();
          requested = undefined;
          if (view.composing || view.compositionStarted || composing(state)) {
            report(tr('请先完成输入法选词。'));
            return true;
          }
          const text = selectedMarkdown(state);
          if (!text) {
            report(tr('当前行为空，剪贴板未更改。'));
            return true;
          }
          try {
            const data = event.clipboardData;
            if (!data) throw new Error(tr('无法访问剪贴板'));
            const html =
              mode === 'copyMarkdown'
                ? ''
                : semanticHtml(
                    text,
                    state.facet(syntaxOptions),
                    state.facet(formattingOptions),
                    state.facet(smartPunctuationMode),
                  );
            data.setData('text/plain', mode === 'copyHtml' ? html : text);
            if (mode === 'copyRich') data.setData('text/html', officeFragment(html));
          } catch {
            report(tr('复制失败，请检查剪贴板后重试。'));
          }
          return true;
        },
      }),
    ),
    copy(view: EditorView, mode: Format) {
      view.focus();
      requested = mode;
      try {
        if (!document.execCommand('copy') || requested) report(tr('复制失败，请重试。'));
      } finally {
        requested = undefined;
      }
    },
    toggle() {
      const mode = preference() === 'copyRich' ? 'copyMarkdown' : 'copyRich';
      try {
        localStorage.setItem('typilex.copy', mode);
        return mode === 'copyRich' ? tr('默认复制为富文本') : tr('默认复制为 Markdown');
      } catch {
        return tr('无法保存复制偏好。');
      }
    },
  };
}
