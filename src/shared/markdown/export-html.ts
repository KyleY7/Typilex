import { tr } from '../i18n';
import { parseExportMarkdown } from './export-parser';
import type { ExportImage } from './export-values';

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function safeLink(url: string): string {
  if (!url || /[\p{Cc} \\]/u.test(url) || url.startsWith('//')) return '';
  if (url.startsWith('#')) return '#heading-' + url.slice(1);
  if (!/^[^/?#]*:/.test(url)) return url;
  if (!/^(https?:\/\/|mailto:)/i.test(url)) return '';
  try {
    const parsed = new URL(url);
    return parsed.username || parsed.password ? '' : parsed.href;
  } catch {
    return '';
  }
}

const styles = new Map(
  Object.entries({
    strong: 'strong',
    emphasis: 'em',
    strike: 'del',
    highlight: 'mark',
    subscript: 'sub',
    superscript: 'sup',
    underline: 'u',
    keyboard: 'kbd',
    code: 'code',
  }),
);
const blocks = new Set(
  'p h1 h2 h3 h4 h5 h6 ul ol li blockquote thead tbody tr th td table'.split(' '),
);
export type Resource =
  | { kind: 'image'; image: ExportImage }
  | { kind: 'math'; source: string; block: boolean }
  | { kind: 'code' | 'diagram'; source: string; language: string };
export function semanticHtml(
  source: string,
  syntax: Parameters<typeof parseExportMarkdown>[1],
  formatting: Parameters<typeof parseExportMarkdown>[2],
  typography: Parameters<typeof parseExportMarkdown>[3] = 'off',
  resource?: (item: Resource, fallback: string) => string,
): string {
  const { tokens, values, presentation } = parseExportMarkdown(
    source,
    syntax,
    formatting,
    typography,
    true,
  );
  const sections = new Map(presentation.map((part) => [part.id, part.runs]));
  const headings = new Map(values.headings.map((item) => [item.id, item]));
  const definitions = new Map<number, string[]>();
  const body: string[] = [];
  const stack = [body];
  let image = 0,
    use = 0;
  const math = (tex: string, block: boolean) => {
    const mark = block ? '$$' : '$';
    const fallback = mark + escapeHtml(tex) + mark;
    return resource?.({ kind: 'math', source: tex, block }, fallback) ?? fallback;
  };
  for (const [id, token] of tokens.entries()) {
    const output = stack.at(-1)!;
    const { type, tag, content } = token;
    if (type === 'footnote_definition_open') {
      const part: string[] = [];
      definitions.set(id, part);
      stack.push(part);
    } else if (type === 'footnote_definition_close') {
      stack.pop();
    } else if (type === 'inline') {
      const links = token.children?.filter((child) => child.type === 'link_open');
      let current: number | undefined;
      for (const run of sections.get(id) ?? []) {
        if (run.role === 'comment') continue;
        const ref = run.role === 'footnote' ? values.uses[use++] : undefined;
        const link = ref?.number ? undefined : run.linkIndex;
        if (current !== undefined && current !== link) {
          output.push('</a>');
          current = undefined;
        }
        if (link !== undefined && current === undefined) {
          const target = links?.[link];
          const href = safeLink(String(target?.attrGet('href') ?? ''));
          const title = String(target?.attrGet('title') ?? '');
          if (href) {
            output.push(
              '<a href="' +
                escapeHtml(href) +
                '"' +
                (title ? ' title="' + escapeHtml(title) + '"' : '') +
                '>',
            );
            current = link;
          }
        }
        let value = escapeHtml(run.text).replaceAll('\n', '<br>');
        if (run.kind === 'math') value = math(run.text, false);
        else if (run.kind === 'image') {
          const item = values.images[image++];
          const fallback = '[' + (value || tr('图片')) + ']';
          value = item && resource ? resource({ kind: 'image', image: item }, fallback) : fallback;
        } else if (ref?.number)
          value =
            '<sup id="ref-' +
            ref.number +
            '-' +
            ref.referenceNumber +
            '"><a href="#note-' +
            ref.number +
            '">' +
            ref.number +
            '</a></sup>';
        for (const style of run.styles) {
          const name = styles.get(style);
          if (name) value = '<' + name + '>' + value + '</' + name + '>';
        }
        output.push(value);
      }
      if (current !== undefined) output.push('</a>');
    } else if (type === 'toc') {
      output.push(
        '<nav><ol>',
        ...values.headings.map(
          (h) =>
            '<li class="level-' +
            h.level +
            '"><a href="#heading-' +
            escapeHtml(h.anchor) +
            '">' +
            escapeHtml(h.text) +
            '</a></li>',
        ),
        '</ol></nav>',
      );
    } else if (type === 'math_block')
      output.push('<div class="math">' + math(content, true) + '</div>');
    else if (type === 'hr') output.push('<hr>');
    else if (type === 'html_block') {
      if (!/^\s*<!--(?:(?!-->)[\s\S])*-->\s*$/.test(content))
        output.push('<pre>' + escapeHtml(content) + '</pre>');
    } else if (type === 'fence' || type === 'code_block') {
      const language = token.info.trim().split(/\s+/)[0] ?? '';
      const fallback = '<pre><code>' + escapeHtml(content) + '</code></pre>';
      output.push(
        resource?.(
          { kind: token.meta?.diagram ? 'diagram' : 'code', language, source: content },
          fallback,
        ) ?? fallback,
      );
    } else if (!token.hidden && blocks.has(tag)) {
      if (token.nesting === -1) {
        output.push('</' + tag + '>');
        continue;
      }
      let attrs = '';
      const heading = headings.get(id);
      if (heading) attrs += ' id="heading-' + escapeHtml(heading.anchor) + '"';
      const start = String(token.attrGet('start') ?? '');
      if (tag === 'ol' && start && /^\d+$/.test(start)) attrs += ' start="' + start + '"';
      if (tag === 'table' && !resource) attrs += ' border="1"';
      if (tag === 'td' || tag === 'th') {
        const align = /^text-align:(center|left|right)$/.exec(String(token.attrGet('style') ?? ''));
        if (align) attrs += ' align="' + align[1] + '"';
      }
      if (token.meta?.firstLineIndent) attrs += ' class="indent"';
      output.push('<' + tag + attrs + '>');
      if (typeof token.meta?.task === 'boolean') output.push(token.meta.task ? '☑ ' : '☐ ');
      if (token.meta?.callout)
        output.push(
          '<strong>' + escapeHtml(String(token.meta.callout).toUpperCase()) + '</strong> ',
        );
    }
  }
  if (values.notes.length) {
    body.push('<section class="footnotes"><ol>');
    for (const note of values.notes) {
      body.push(
        '<li id="note-' + note.number + '">',
        (definitions.get(note.definitionId) ?? []).join(''),
      );
      note.referenceIds.forEach((_, i) =>
        body.push(' <a href="#ref-' + note.number + '-' + (i + 1) + '">↩</a>'),
      );
      body.push('</li>');
    }
    body.push('</ol></section>');
  }
  return body.join('');
}
