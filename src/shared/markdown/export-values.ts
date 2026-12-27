import type { Token } from 'markdown-it';
import GithubSlugger, { slug } from 'github-slugger';
import folding from './unicode-case-folding.json';
import type { FormattingOptions } from './formatting-options';

export interface ExportDefinition {
  readonly id: number;
  readonly label: string;
  readonly sourceLabel: string;
  readonly hasContent: boolean;
}
export interface ExportFootnoteUse {
  readonly id: string;
  readonly label: string;
  readonly sourceLabel: string;
  readonly owner?: number;
  readonly number?: number;
  readonly referenceNumber?: number;
}
export interface ExportNote {
  readonly label: string;
  readonly number: number;
  readonly definitionId: number;
  readonly referenceIds: readonly string[];
}
export interface ExportHeading {
  readonly id: number;
  readonly level: number;
  readonly text: string;
  readonly anchor: string;
}
export interface ExportImage {
  readonly width?: number;
  readonly id: string;
  readonly source: string;
  readonly alt: string;
  readonly title?: string;
}
export interface ExportValues {
  readonly definitions: readonly ExportDefinition[];
  readonly uses: readonly ExportFootnoteUse[];
  readonly notes: readonly ExportNote[];
  readonly headings: readonly ExportHeading[];
  readonly images: readonly ExportImage[];
}

/** Same label contract, implemented over strings and shared Unicode data only. */
function labelKey(source: string): string {
  const table: Readonly<Record<string, string>> = folding;
  return [...source.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '').replace(/[ \t\r\n]+/g, ' ')]
    .map((character) => table[character.codePointAt(0)!] ?? character)
    .join('');
}

const htmlStyles = new Set([
  'u',
  'ins',
  'sub',
  'sup',
  'kbd',
  'mark',
  'strong',
  'b',
  'em',
  'i',
  'del',
  's',
  'code',
]);
function hiddenHeadingTags(tokens: readonly Token[]): Set<number> {
  const hidden = new Set<number>(),
    stack: Array<{ name: string; index: number }> = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.type !== 'html_inline') continue;
    const match = /^<(\/?)([A-Za-z][A-Za-z0-9-]*)(?=[\s/>])[\s\S]*>$/.exec(token.content);
    if (!match || !htmlStyles.has(match[2]!.toLowerCase())) continue;
    const name = match[2]!.toLowerCase();
    if (!match[1]) {
      if (!/\/\s*>$/.test(token.content)) stack.push({ name, index });
    } else {
      const open = stack.at(-1);
      if (!open || open.name !== name) {
        stack.length = 0;
        continue;
      }
      stack.pop();
      hidden.add(open.index);
      hidden.add(index);
    }
  }
  return hidden;
}

/** Plain text for different semantic consumers, without evaluating source HTML. */
function inlineText(
  tokens: readonly Token[],
  purpose: 'heading' | 'alt',
  formatting: Readonly<FormattingOptions>,
): string {
  const hidden = purpose === 'heading' ? hiddenHeadingTags(tokens) : new Set<number>();
  let result = '';
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (hidden.has(index)) continue;
    if (token.meta?.originalHtmlBreak) {
      if (purpose === 'heading') result += formatting.renderHtmlBreaks ? ' ' : token.content;
      continue;
    }
    if (token.type === 'image') {
      result += inlineText(token.children ?? [], 'alt', formatting);
      continue;
    }
    if (token.type === 'emoji') {
      result += purpose === 'alt' ? token.markup : token.content;
      continue;
    }
    if (token.type === 'math_inline') {
      result += purpose === 'alt' ? '$' + token.content + '$' : token.content;
      continue;
    }
    if (token.type === 'footnote_reference') {
      if (purpose === 'alt') result += token.markup;
      continue;
    }
    if (token.type === 'softbreak' || token.type === 'hardbreak') {
      result += ' ';
      continue;
    }
    if (token.type === 'html_inline') {
      if (purpose === 'alt') {
        if (token.content.startsWith('<?')) result += token.content;
        continue;
      }
      if (token.content.startsWith('<!--')) continue;
      if (formatting.renderHtmlBreaks && /^<br(?:\s[^<>]*)?\s*\/?\s*>$/i.test(token.content))
        result += ' ';
      else result += token.content;
      continue;
    }
    if (token.type === 'text' || token.type === 'code_inline') result += token.content;
  }
  return result;
}

/** Derive semantic values from independent tokens, without editor ranges or AST results. */
export function buildExportValues(
  tokens: readonly Token[],
  formatting: Readonly<FormattingOptions>,
): ExportValues {
  const definitions: ExportDefinition[] = [],
    uses: Array<
      Omit<ExportFootnoteUse, 'number' | 'referenceNumber'> & {
        number?: number;
        referenceNumber?: number;
      }
    > = [],
    images: ExportImage[] = [],
    headings: ExportHeading[] = [];
  const owners: number[] = [],
    slugger = new GithubSlugger();
  const inline = (children: readonly Token[], path: string) => {
    for (let index = 0; index < children.length; index++) {
      const token = children[index]!,
        id = path + '/' + index;
      if (token.type === 'image') {
        images.push(
          Object.freeze({
            id,
            source: String(token.attrGet('src') ?? ''),
            ...(token.attrGet('width') ? { width: Number(token.attrGet('width')) } : {}),
            alt: inlineText(token.children ?? [], 'alt', formatting),
            ...(token.attrGet('title') === null ? {} : { title: String(token.attrGet('title')) }),
          }),
        );
        // Image labels are opaque to both footnote ownership and resource enumeration.
        continue;
      }
      if (token.type === 'footnote_reference') {
        const owner = owners.at(-1);
        uses.push({
          id,
          label: labelKey(token.content),
          sourceLabel: token.content,
          ...(owner === undefined ? {} : { owner }),
        });
      }
      if (token.children) inline(token.children, id);
    }
  };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.type === 'footnote_definition_open') {
      const sourceLabel = String(token.meta?.label ?? '');
      definitions.push(
        Object.freeze({
          id: index,
          label: labelKey(sourceLabel),
          sourceLabel,
          hasContent: token.meta?.hasContent === true,
        }),
      );
      owners.push(index);
    } else if (token.type === 'footnote_definition_close') owners.pop();
    if (token.type === 'heading_open' && !owners.length) {
      const body = tokens[index + 1];
      const text = inlineText(body?.children ?? [], 'heading', formatting)
        .replace(/[\t\r\n ]+/g, ' ')
        .trim();
      const canonical = inlineText(body?.children ?? [], 'heading', {
        ...formatting,
        renderHtmlBreaks: true,
      })
        .replace(/[\t\r\n ]+/g, ' ')
        .trim();
      headings.push(
        Object.freeze({
          id: index,
          level: Number(token.tag.slice(1)),
          text,
          anchor: slugger.slug(slug(canonical) ? canonical : 'section'),
        }),
      );
    }
    if (token.type === 'inline') inline(token.children ?? [], String(index));
  }
  const first = new Map<string, ExportDefinition>();
  for (const definition of definitions)
    if (definition.hasContent && !first.has(definition.label))
      first.set(definition.label, definition);
  const owned = new Map<number, typeof uses>(),
    main: typeof uses = [];
  for (const use of uses) {
    if (use.owner === undefined) main.push(use);
    else {
      const entries = owned.get(use.owner) ?? [];
      entries.push(use);
      owned.set(use.owner, entries);
    }
  }
  const notes: Array<{
      label: string;
      number: number;
      definitionId: number;
      referenceIds: string[];
    }> = [],
    known = new Map<string, (typeof notes)[number]>();
  const visit = (use: (typeof uses)[number]) => {
    const definition = first.get(use.label);
    if (!definition) return;
    let note = known.get(use.label);
    if (!note) {
      note = {
        label: use.label,
        number: notes.length + 1,
        definitionId: definition.id,
        referenceIds: [],
      };
      notes.push(note);
      known.set(use.label, note);
    }
    note.referenceIds.push(use.id);
    use.number = note.number;
    use.referenceNumber = note.referenceIds.length;
  };
  main.forEach(visit);
  for (let index = 0; index < notes.length; index++)
    for (const use of owned.get(notes[index]!.definitionId) ?? []) visit(use);
  return Object.freeze({
    definitions: Object.freeze(definitions),
    uses: Object.freeze(uses.map((use) => Object.freeze(use))),
    notes: Object.freeze(
      notes.map((note) =>
        Object.freeze({ ...note, referenceIds: Object.freeze(note.referenceIds) }),
      ),
    ),
    headings: Object.freeze(headings),
    images: Object.freeze(images),
  });
}
