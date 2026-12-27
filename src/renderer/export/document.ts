import { tr } from '../../shared/i18n';
import type { EditorState } from '@codemirror/state';
import { classHighlighter, highlightTree } from '@lezer/highlight';
import { semanticHtml, escapeHtml, type Resource } from '../../shared/markdown/export-html';
import { syntaxOptions } from '../editor/syntax-options';
import { formattingOptions } from '../editor/formatting-options';
import { smartPunctuationMode } from '../editor/input-options';
import { mathState } from '../editor/math-state';
import { MathRenderer } from '../editor/math/client';
import { diagramDOM } from '../editor/diagram/dom';
import { codeLanguageRegistry } from '../editor/code-languages';

async function highlight(source: string, language: string) {
  const description = codeLanguageRegistry.resolve(language);
  if (!description || source.length > 500000)
    return '<pre><code>' + escapeHtml(source) + '</code></pre>';
  const parser = (await description.load()).language.parser;
  const output: string[] = [];
  let at = 0;
  highlightTree(parser.parse(source), classHighlighter, (from, to, classes) => {
    output.push(
      escapeHtml(source.slice(at, from)),
      '<span class="' + escapeHtml(classes) + '">' + escapeHtml(source.slice(from, to)) + '</span>',
    );
    at = to;
  });
  output.push(escapeHtml(source.slice(at)));
  return '<pre><code>' + output.join('') + '</code></pre>';
}
// Serialize only the resolved palette and validated typography, never a user stylesheet.
function readingStyle() {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const color = (property: string, name: string) => {
    const value = styles.getPropertyValue('--' + name).trim();
    return /^(?:#[a-f\d]{3,8}|[a-z]+|(?:rgb|hsl)a?\([\d.,% /+-]+\))$/i.test(value) &&
      CSS.supports('color', value)
      ? property + ':' + value + ';'
      : '';
  };
  const rules =
    color('background', 'paper') +
    color('color', 'ink') +
    color('--line', 'line') +
    color('--surface', 'subtle');
  const font = (name: string) => {
    const value = styles.getPropertyValue('--font-' + name).trim();
    return /^"[\p{L}\p{M}\p{N}_ .()-]{1,80}",\s*(?:sans-serif|serif|monospace)$/u.test(value)
      ? 'font-family:' + value + ';'
      : '';
  };
  const width = styles.getPropertyValue('--reading-width').trim();
  const size = styles.getPropertyValue('--reading-size').trim();
  return (
    ' body{' +
    rules +
    (/^\d{3,4}px$/.test(width) ? 'max-width:' + width + ';' : '') +
    (/^\d{1,2}(?:\.\d+)?px$/.test(size) ? 'font-size:' + size + ';' : '') +
    (font('standard') || font('serif')) +
    '} blockquote{' +
    font('serif') +
    '} h1,h2,h3,h4,h5,h6{' +
    font(root.dataset.palette === 'press' ? 'serif' : 'sans') +
    '} code,kbd,pre{' +
    font('mono') +
    '}'
  );
}
function theme(dark: boolean) {
  return (
    'body{margin:0 auto;padding:4vw;max-width:48rem;font:17px/1.8 Georgia,"Noto Serif SC",serif;overflow-wrap:anywhere;background:' +
    (dark ? '#141414;color:#eee' : 'white;color:#191919') +
    ';--line:' +
    (dark ? '#484848' : '#ddd') +
    ';--surface:' +
    (dark ? '#252525' : '#f5f5f5') +
    '} h1,h2,h3,h4{line-height:1.35;margin:1.65em 0 .7em;break-after:avoid} h1:first-child{margin-top:0} h1{font-size:2.3em} a{color:inherit;text-underline-offset:.2em} table{border-collapse:collapse;width:100%} th,td{border:1px solid var(--line);padding:.4em .7em} th,pre,code,kbd{background:var(--surface)} pre{padding:1em;white-space:pre-wrap;border-radius:.4em} code,kbd{font: .9em/1.6 Consolas,monospace} blockquote{margin-left:0;padding-left:1em;border-left:3px solid var(--line)} img,svg{max-width:100%;height:auto} .diagram{display:block;margin:auto;background:white} .footnotes{font-size:.87em;border-top:1px solid var(--line)} .indent{text-indent:2em} .math{text-align:center;margin:1em 0} .number{float:right} .level-2{margin-left:1em}.level-3{margin-left:2em} .tok-keyword,.tok-typeName{font-weight:bold;color:' +
    (dark ? '#d6baff' : '#60399b') +
    '}.tok-string,.tok-number{color:' +
    (dark ? '#95dac4' : '#086354') +
    '}.tok-comment{opacity:.7;font-style:italic} pre,tr,img,.math{break-inside:avoid} @media print{body{padding:0;max-width:none;font-size:11pt;print-color-adjust:exact}}'
  );
}

export async function exportDocument(
  id: string,
  title: string,
  state: EditorState,
  appearance: 'light' | 'dark' | 'plain',
) {
  const css = appearance === 'plain' ? '' : theme(appearance === 'dark') + readingStyle();
  const jobs: Array<{ item: Resource; fallback: string }> = [];
  const { engine, numbering } = state.field(mathState);
  const body = semanticHtml(
    state.doc.toString(),
    state.facet(syntaxOptions),
    state.facet(formattingOptions),
    state.facet(smartPunctuationMode),
    (item, fallback) => {
      // Only the emitter creates these elements. Source text always escapes angle brackets.
      return '<resource-' + (jobs.push({ item, fallback }) - 1) + '>';
    },
  );
  const worker = new MathRenderer();
  const warnings: string[] = [];
  let number = 0,
    size = body.length;
  async function render(item: Resource) {
    switch (item.kind) {
      case 'math': {
        const label =
          item.block && numbering ? '<span class="number">(' + ++number + ')</span>' : '';
        const result = await worker.request({ engine, tex: item.source, display: item.block });
        if (!result.ok || !result.mathml) throw Error(tr('公式'));
        return label + result.mathml;
      }
      case 'diagram': {
        const result = await window.desktop.renderDiagram(item.source);
        if (!result.ok || !result.value.ok) throw Error(tr('图表'));
        const svg = diagramDOM(document, result.value.svg, '');
        const data = encodeURIComponent(new XMLSerializer().serializeToString(svg));
        return (
          '<img class="diagram" alt="图表" src="data:image/svg+xml;charset=utf-8,' + data + '">'
        );
      }
      case 'image': {
        const image = item.image;
        const result = await window.desktop.loadImage({ id, source: image.source });
        if (!result.ok) throw Error(tr('图片'));
        return (
          '<img alt="' +
          escapeHtml(image.alt) +
          '"' +
          (image.title ? ' title="' + escapeHtml(image.title) + '"' : '') +
          (image.width ? ' width="' + image.width + '"' : '') +
          ' src="' +
          escapeHtml(result.value.data) +
          '">'
        );
      }
      case 'code':
        return highlight(item.source, item.language);
    }
  }
  const fragments: string[] = [];
  try {
    for (const { item, fallback } of jobs) {
      let html: string;
      try {
        html = await render(item);
      } catch {
        warnings.push(item.kind);
        html = fallback;
      }
      size += html.length;
      if (size > 96 * 1024 * 1024) throw Error(tr('内嵌资源过大，请拆分文档。'));
      fragments.push(html);
    }
  } finally {
    worker.destroy();
  }
  const html =
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\';img-src data:;style-src \'unsafe-inline\';base-uri \'none\';form-action \'none\'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    escapeHtml(title) +
    '</title>' +
    (css ? '<style>' + css + '</style>' : '') +
    '</head><body>' +
    body.replace(/<resource-(\d+)>/g, (_, index) => fragments[Number(index)]!) +
    '</body></html>';
  return { html, warnings };
}
