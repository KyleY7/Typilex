import { decodeHTMLStrict } from 'entities';
export interface ImageMarkup {
  source: string;
  alt: string;
  title?: string;
  width?: number;
}
export function htmlImage(raw: string): ImageMarkup | undefined {
  if (raw.length > 65536 || !/^<img\s/i.test(raw)) return;
  const tag = /^<img((?:\s+(?:src|alt|title|width)\s*=\s*(?:"[^"<>]*"|'[^'<>]*'))+)\s*\/?>$/i.exec(
    raw,
  );
  if (!tag) return;
  const attrs = new Map<string, string>();
  for (const pair of tag[1].matchAll(/(src|alt|title|width)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const k = pair[1].toLowerCase();
    if (attrs.has(k)) return;
    attrs.set(k, decodeHTMLStrict(pair[2] ?? pair[3]));
  }
  const source = attrs.get('src'),
    alt = attrs.get('alt'),
    title = attrs.get('title'),
    width = attrs.get('width');
  if (!source || alt === undefined || [source, alt, title ?? ''].some((v) => /[\p{Cc}]/u.test(v)))
    return;
  if (width !== undefined && (!/^[1-9]\d{0,3}$/.test(width) || Number(width) > 4096)) return;
  return {
    source,
    alt,
    ...(title !== undefined ? { title } : {}),
    ...(width ? { width: Number(width) } : {}),
  };
}
const escape = (s: string) =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
export function htmlMarkup(image: ImageMarkup) {
  return (
    '<img src="' +
    escape(image.source) +
    '" alt="' +
    escape(image.alt) +
    '"' +
    (image.title !== undefined ? ' title="' + escape(image.title) + '"' : '') +
    (image.width ? ' width="' + image.width + '"' : '') +
    ' />'
  );
}
export function markdownMarkup(image: ImageMarkup) {
  const literal = (s: string) => s.replaceAll('&', '&amp;').replace(/[[\]\\*_\x60<>]/g, '\\$&');
  const src = image.source
    .replace(/[ ()<>\\"]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replaceAll('&', '&amp;');
  return (
    '![' +
    literal(image.alt) +
    '](' +
    src +
    (image.title ? ' "' + literal(image.title).replaceAll('"', '\\"') + '"' : '') +
    ')'
  );
}
