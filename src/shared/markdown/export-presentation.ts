import type { Token } from 'markdown-it';
import type { FormattingOptions } from './formatting-options';
import type { ExportValues } from './export-values';

export type ExportTypographyMode = 'off' | 'input' | 'render';
export interface ExportPresentationRun {
  readonly linkIndex?: number;
  readonly text: string;
  readonly styles: readonly string[];
  readonly kind: 'text' | 'break' | 'math' | 'image' | 'footnote';
  readonly role?: 'comment' | 'footnote';
}
export interface ExportInlinePresentation {
  readonly id: number;
  readonly runs: readonly ExportPresentationRun[];
}
/** Snapshot before markdown-it's text_join erases entity and escape provenance. */
export interface PresentationToken {
  readonly type: string;
  readonly tag: string;
  readonly nesting: number;
  readonly content: string;
  readonly markup: string;
  readonly info: string;
  readonly children?: readonly PresentationToken[];
}
export function presentationTokens(tokens: readonly Token[]): readonly PresentationToken[] {
  return tokens.map((token) => ({
    type: token.type,
    tag: token.tag,
    nesting: token.nesting,
    content: token.content,
    markup: token.markup,
    info: token.info,
    ...(token.children ? { children: presentationTokens(token.children) } : {}),
  }));
}
const htmlStyles: Readonly<Record<string, string>> = Object.freeze({
  u: 'underline',
  ins: 'underline',
  sub: 'subscript',
  sup: 'superscript',
  kbd: 'keyboard',
  mark: 'highlight',
  strong: 'strong',
  b: 'strong',
  em: 'emphasis',
  i: 'emphasis',
  del: 'strike',
  s: 'strike',
  code: 'code',
});
const markdownStyles: Readonly<Record<string, string>> = Object.freeze({
  strong: 'strong',
  em: 'emphasis',
  s: 'strike',
  mark: 'highlight',
  sub: 'subscript',
  sup: 'superscript',
  a: 'link',
});
interface MutableRun {
  linkIndex?: number;
  text: string;
  styles: string[];
  kind: ExportPresentationRun['kind'];
  context: string;
  eligible: boolean;
  group: number;
  role?: ExportPresentationRun['role'];
}
interface Atom {
  run: number;
  from: number;
  to: number;
  text: string;
  eligible: boolean;
  group: number;
}

/** Independent string implementation; no editor atoms, offsets, tree or punctuation helpers. */
function punctuate(runs: MutableRun[]): void {
  const atoms: Atom[] = [];
  for (let index = 0; index < runs.length; index++) {
    const run = runs[index]!;
    if (!run.eligible) {
      if (run.context)
        atoms.push({
          run: index,
          from: 0,
          to: run.text.length,
          text: run.context,
          eligible: false,
          group: run.group,
        });
      continue;
    }
    let end = run.text.length;
    const incomplete = run.text.lastIndexOf('<');
    if (incomplete >= 0 && /^<\/?[A-Za-z][\w:-]*(?:\s[^<>]*)?$/.test(run.text.slice(incomplete)))
      end = incomplete;
    const content = run.text.slice(0, end);
    let at = 0;
    for (const match of content.matchAll(/["']|-+|\.+/g)) {
      if (match.index > at)
        atoms.push({
          run: index,
          from: at,
          to: match.index,
          text: content.slice(at, match.index),
          eligible: false,
          group: run.group,
        });
      atoms.push({
        run: index,
        from: match.index,
        to: match.index + match[0].length,
        text: match[0],
        eligible: true,
        group: run.group,
      });
      at = match.index + match[0].length;
    }
    if (at < end)
      atoms.push({
        run: index,
        from: at,
        to: end,
        text: content.slice(at),
        eligible: false,
        group: run.group,
      });
  }
  const replacements = new Map<number, Array<{ from: number; to: number; text: string }>>();
  const add = (atom: Atom, text: string) => {
    const list = replacements.get(atom.run) ?? [];
    list.push({ from: atom.from, to: atom.to, text });
    replacements.set(atom.run, list);
  };
  let previous = '',
    prose = false;
  const last = (text: string) => Array.from(text).at(-1) ?? '';
  for (let index = 0; index < atoms.length; index++) {
    const atom = atoms[index]!,
      before = previous,
      hadProse = prose;
    previous = last(atom.text);
    if (atom.text.trim()) prose = true;
    if (!atom.eligible) continue;
    if (atom.text === '"' || atom.text === "'") {
      const after = Array.from(atoms[index + 1]?.text ?? '')[0] ?? '';
      const contraction =
        atom.text === "'" && /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after);
      const opening = !before || /[\s([{<—–“‘«‹]/u.test(before);
      const text = contraction
        ? '’'
        : atom.text === '"'
          ? opening
            ? '“'
            : '”'
          : opening
            ? '‘'
            : '’';
      add(atom, text);
      previous = text;
      continue;
    }
    let end = index + 1,
      count = atom.text.length;
    while (
      end < atoms.length &&
      atoms[end]!.eligible &&
      atoms[end]!.group === atom.group &&
      atoms[end]!.text[0] === atom.text[0] &&
      /^(?:-+|\.+)$/.test(atoms[end]!.text)
    ) {
      count += atoms[end]!.text.length;
      end++;
    }
    const text =
      atom.text[0] === '.'
        ? count === 3
          ? '…'
          : undefined
        : hadProse
          ? count === 2
            ? '–'
            : count === 3
              ? '—'
              : undefined
          : undefined;
    if (text) {
      add(atom, text);
      for (let next = index + 1; next < end; next++) add(atoms[next]!, '');
    }
    previous = text ?? atom.text[0]!;
    index = end - 1;
  }
  for (const [index, edits] of replacements) {
    const run = runs[index]!;
    let text = '',
      at = 0;
    for (const edit of edits) {
      text += run.text.slice(at, edit.from) + edit.text;
      at = edit.to;
    }
    run.text = text + run.text.slice(at);
  }
}

/** Safe presentation values only: no HTML evaluation, attribute copying, DOM or source rewriting. */
export function buildExportPresentation(
  tokens: readonly PresentationToken[],
  formatting: Readonly<FormattingOptions>,
  values: ExportValues,
  typography: ExportTypographyMode = 'off',
  detailed = false,
): readonly ExportInlinePresentation[] {
  const result: ExportInlinePresentation[] = [];
  let imageIndex = 0,
    useIndex = 0;
  for (let block = 0; block < tokens.length; block++) {
    const token = tokens[block]!;
    if (token.type !== 'inline') continue;
    const children = token.children ?? [],
      runs: MutableRun[] = [],
      hidden = new Set<number>();
    const htmlRanges: Array<{ from: number; to: number; style: string }> = [];
    const stack: Array<{ name: string; index: number }> = [];
    for (let index = 0; index < children.length; index++) {
      const child = children[index]!;
      if (child.type !== 'html_inline') continue;
      const match = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)(?=[\s/>])[\s\S]*>$/.exec(child.content);
      if (!match) continue;
      const name = match[2]!.toLowerCase();
      if (!Object.hasOwn(htmlStyles, name)) continue;
      if (!match[1]) {
        if (!/\/\s*>$/.test(child.content)) stack.push({ name, index });
        continue;
      }
      const open = stack.at(-1);
      if (!open || open.name !== name) {
        stack.length = 0;
        continue;
      }
      stack.pop();
      if (open.index + 1 === index) continue;
      hidden.add(open.index);
      hidden.add(index);
      htmlRanges.push({ from: open.index, to: index, style: htmlStyles[name]! });
    }
    const markdown: string[] = [];
    const htmlEvents = new Map<number, Array<{ style: string; delta: number }>>();
    for (const range of htmlRanges)
      for (const [position, delta] of [
        [range.from + 1, 1],
        [range.to, -1],
      ] as const) {
        const events = htmlEvents.get(position) ?? [];
        events.push({ style: range.style, delta });
        htmlEvents.set(position, events);
      }
    const activeHtml = new Map<string, number>();
    let linkIndex = -1;
    let group = 0,
      autoLinkDepth = 0;
    const add = (
      text: string,
      styles: string[],
      eligible: boolean,
      context = text,
      kind: MutableRun['kind'] = 'text',
      role?: ExportPresentationRun['role'],
    ) => {
      if (text || (detailed && kind === 'image'))
        runs.push({
          ...(detailed && styles.includes('link') ? { linkIndex } : {}),
          text,
          styles: [...new Set(styles)].sort(),
          eligible,
          context,
          kind,
          group,
          ...(role ? { role } : {}),
        });
    };
    for (let index = 0; index < children.length; index++) {
      const child = children[index]!,
        type = child.type;
      for (const event of htmlEvents.get(index) ?? []) {
        const count = (activeHtml.get(event.style) ?? 0) + event.delta;
        if (count) activeHtml.set(event.style, count);
        else activeHtml.delete(event.style);
      }
      const styles = [...markdown, ...activeHtml.keys()];
      const protectedStyle = styles.includes('code') || styles.includes('keyboard');
      if (hidden.has(index)) {
        group++;
        continue;
      }
      if (child.nesting) {
        if (type === 'link_open') linkIndex++;
        if (child.type === 'link_open' && child.info === 'auto') autoLinkDepth++;
        if (child.type === 'link_close' && child.info === 'auto') autoLinkDepth--;
        const style = Object.hasOwn(markdownStyles, child.tag)
          ? markdownStyles[child.tag]
          : undefined;
        if (style) {
          if (child.nesting === 1) markdown.push(style);
          else markdown.splice(markdown.lastIndexOf(style), 1);
        }
        group++;
        continue;
      }
      if (type === 'text' || type === 'text_special') {
        add(
          child.content,
          styles,
          type === 'text' && !protectedStyle && !autoLinkDepth,
          protectedStyle || autoLinkDepth ? '\uFFFC' : child.content,
        );
        continue;
      }
      if (type === 'code_inline') {
        add(child.content, [...styles, 'code'], false, '\uFFFC');
        group++;
        continue;
      }
      if (type === 'math_inline') {
        add(child.content, styles, false, '\uFFFC', 'math');
        group++;
        continue;
      }
      if (type === 'image') {
        add(values.images[imageIndex++]?.alt ?? child.content, styles, false, '\uFFFC', 'image');
        group++;
        continue;
      }
      if (type === 'footnote_reference') {
        const use = values.uses[useIndex++];
        add(
          use?.number === undefined ? child.markup : String(use.number),
          styles,
          false,
          '\uFFFC',
          use?.number === undefined ? 'text' : 'footnote',
          'footnote',
        );
        group++;
        continue;
      }
      if (type === 'emoji') {
        add(child.content, styles, false);
        group++;
        continue;
      }
      if (type === 'hardbreak' || type === 'softbreak') {
        const text =
          type === 'hardbreak' || formatting.preserveSingleNewline || protectedStyle ? '\n' : ' ';
        add(text, styles, false, text, type === 'hardbreak' ? 'break' : 'text');
        group++;
        continue;
      }
      if (type === 'html_inline') {
        const content = child.content;
        if (content.startsWith('<!--') && content.endsWith('-->'))
          add(
            content.length > 7 ? content.slice(4, -3) : content,
            content.length > 7 ? [...styles, 'comment'] : styles,
            false,
            '\uFFFC',
            'text',
            'comment',
          );
        else if (formatting.renderHtmlBreaks && /^<br(?:\s[^<>]*)?\s*\/?\s*>$/i.test(content))
          add('\n', styles, false, '\n', 'break');
        else add(content, styles, false, '');
        group++;
        continue;
      }
      add(child.content, styles, false);
      group++;
    }
    if (typography === 'render') punctuate(runs);
    const compact: ExportPresentationRun[] = [];
    for (const run of runs) {
      if (!run.text && !(detailed && run.kind === 'image')) continue;
      const previous = compact.at(-1);
      if (
        !detailed &&
        previous &&
        previous.kind === run.kind &&
        previous.role === run.role &&
        JSON.stringify(previous.styles) === JSON.stringify(run.styles)
      )
        compact[compact.length - 1] = Object.freeze({
          ...previous,
          text: previous.text + run.text,
        });
      else
        compact.push(
          Object.freeze({
            text: run.text,
            styles: Object.freeze(run.styles),
            ...(run.linkIndex !== undefined ? { linkIndex: run.linkIndex } : {}),
            kind: run.kind,
            ...(run.role ? { role: run.role } : {}),
          }),
        );
    }
    result.push(Object.freeze({ id: block, runs: Object.freeze(compact) }));
  }
  return Object.freeze(result);
}
