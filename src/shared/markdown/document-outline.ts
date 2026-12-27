import { RangeSet, RangeValue, type ChangeDesc, type Range, type Text } from '@codemirror/state';
import { codeSpanSource } from './code-span-source';
import type { SyntaxNode, Tree } from '@lezer/common';
import GithubSlugger, { slug } from 'github-slugger';
import { inlineSemanticSpans, projectInline } from './inline-projection';
import { buildReferenceIndex, type ReferenceIndex } from './references';
import {
  changedSemanticRanges,
  mergeSemanticRanges,
  removeSemanticRanges,
} from './semantic-ranges';
import type { SourceRange } from './inline-types';
import { semanticTargetsMayExist } from './semantic-targets';
import type { SmartPunctuationMode } from './smart-punctuation';
import { defaultFormattingOptions, type FormattingOptions } from './formatting-options';

export interface OutlineHeading extends SourceRange {
  level: number;
  text: string;
  anchor: string;
}
export type DirectoryEntry = Pick<OutlineHeading, 'level' | 'text' | 'anchor'>;
class HeadingValue extends RangeValue {
  constructor(
    readonly level: number,
    readonly text: string,
  ) {
    super();
  }
}
class DirectoryValue extends RangeValue {}

/** The same inline projection as preview, with non-title comments/notes omitted. */
export function headingText(
  doc: Text,
  node: SyntaxNode,
  references?: ReferenceIndex,
  typography: SmartPunctuationMode = 'off',
  formatting: Readonly<FormattingOptions> = defaultFormattingOptions,
): string {
  const spans = inlineSemanticSpans(
    doc,
    node,
    doc.length,
    references,
    undefined,
    typography,
    formatting,
  );
  const replacements: Array<SourceRange & { text: string }> = [];
  const inspect = (child: SyntaxNode): void => {
    if (child.name === 'InlineCode') {
      const code = codeSpanSource(doc, child);
      if (code) {
        replacements.push({ from: child.from, to: child.to, text: code.text });
        return;
      }
    }
    if (['HeaderMark', 'QuoteMark', 'Comment', 'FootnoteReference'].includes(child.name)) {
      const setextUnderline = child.name === 'HeaderMark' && /^SetextHeading/.test(node.name);
      replacements.push({
        from: setextUnderline ? doc.lineAt(child.from).from : child.from,
        to: child.to,
        text: '',
      });
      return;
    }
    if (child.name === 'Image') {
      for (let part = child.firstChild; part; part = part.nextSibling) {
        if (['LinkMark', 'URL', 'LinkTitle', 'LinkLabel'].includes(part.name))
          replacements.push({ from: part.from, to: part.to, text: '' });
        else {
          spans.push(
            ...inlineSemanticSpans(
              doc,
              part,
              doc.length,
              references,
              undefined,
              typography,
              formatting,
            ),
          );
          inspect(part);
        }
      }
      return;
    }
    for (let part = child.firstChild; part; part = part.nextSibling) inspect(part);
  };
  inspect(node);
  const projection = projectInline(spans);
  replacements.push(
    ...projection.hiddenRanges.map((range) => ({ ...range, text: '' })),
    ...projection.inlineWidgets.map((range) => ({
      ...range,
      text: range.kind === 'break' ? ' ' : range.text,
    })),
  );
  replacements.sort((a, b) => a.from - b.from || b.to - a.to);
  let position = node.from,
    result = '';
  for (const replacement of replacements) {
    if (replacement.from < position || replacement.to > node.to) continue;
    result += doc.sliceString(position, replacement.from) + replacement.text;
    position = replacement.to;
  }
  return (result + doc.sliceString(position, node.to)).replace(/[\t\r\n ]+/g, ' ').trim();
}

function collect(
  doc: Text,
  tree: Tree,
  ranges: readonly SourceRange[],
  parsedTo: number,
  references: ReferenceIndex,
  completeFixedTrees = false,
) {
  const headings: Range<HeadingValue>[] = [],
    directories: Range<DirectoryValue>[] = [],
    seen = new Set<string>();
  for (const range of semanticTargetsMayExist(tree, 'outline', ranges, completeFixedTrees)
    ? ranges
    : [])
    tree.iterate({
      from: range.from,
      to: range.to,
      enter(ref) {
        if (ref.name === 'Document') return;
        if (
          ref.to > parsedTo ||
          ['Frontmatter', 'FencedCode', 'CodeBlock', 'HTMLBlock', 'CommentBlock'].includes(ref.name)
        )
          return false;
        const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(ref.name);
        if (heading) {
          for (let ancestor = ref.node.parent; ancestor; ancestor = ancestor.parent)
            if (ancestor.name === 'FootnoteDefinition') return false;
          const key = `h:${ref.from}:${ref.to}`;
          if (!seen.has(key)) {
            seen.add(key);
            headings.push(
              new HeadingValue(Number(heading[1]), headingText(doc, ref.node, references)).range(
                ref.from,
                ref.to,
              ),
            );
          }
          return false;
        }
        if (ref.name === 'TableOfContents') {
          const key = `t:${ref.from}:${ref.to}`;
          if (!seen.has(key)) {
            seen.add(key);
            directories.push(new DirectoryValue().range(ref.from, ref.to));
          }
          return false;
        }
      },
    });
  return { headings, directories };
}

/** Persistent source positions; document-order slug allocation is derived lazily. */
export class DocumentOutline {
  private cachedHeadings?: readonly OutlineHeading[];
  private cachedDirectory?: readonly DirectoryEntry[];
  constructor(
    readonly ranges: RangeSet<HeadingValue>,
    readonly directories: RangeSet<DirectoryValue>,
    readonly scannedRanges: readonly SourceRange[],
  ) {}
  get headings(): readonly OutlineHeading[] {
    if (this.cachedHeadings) return this.cachedHeadings;
    const slugger = new GithubSlugger(),
      result: OutlineHeading[] = [];
    for (const cursor = this.ranges.iter(); cursor.value; cursor.next()) {
      const { level, text } = cursor.value;
      result.push({
        from: cursor.from,
        to: cursor.to,
        level,
        text,
        anchor: slugger.slug(slug(text) ? text : 'section'),
      });
    }
    return (this.cachedHeadings = result);
  }
  get entries(): readonly DirectoryEntry[] {
    return (this.cachedDirectory ??= this.headings.map(({ level, text, anchor }) => ({
      level,
      text,
      anchor,
    })));
  }
  target(fragment: string): OutlineHeading | undefined {
    if (!fragment.startsWith('#')) return;
    let anchor: string;
    try {
      anchor = decodeURIComponent(fragment.slice(1));
    } catch {
      return;
    }
    return this.headings.find((heading) => heading.anchor === anchor);
  }
  directoryRanges(): SourceRange[] {
    const result: SourceRange[] = [];
    for (const cursor = this.directories.iter(); cursor.value; cursor.next())
      result.push({ from: cursor.from, to: cursor.to });
    return result;
  }
}
export function buildDocumentOutline(
  doc: Text,
  tree: Tree,
  parsedTo = doc.length,
  references = buildReferenceIndex(doc, tree, parsedTo),
): DocumentOutline {
  const ranges = [{ from: 0, to: Math.min(parsedTo, tree.length) }],
    entries = collect(doc, tree, ranges, Math.min(parsedTo, tree.length), references);
  return new DocumentOutline(
    RangeSet.of(entries.headings, true),
    RangeSet.of(entries.directories, true),
    ranges,
  );
}
export function updateDocumentOutline(
  previous: DocumentOutline,
  oldDoc: Text,
  oldTree: Tree,
  doc: Text,
  tree: Tree,
  changes: ChangeDesc,
  parsedTo: number,
  references: ReferenceIndex,
  extraRanges: readonly SourceRange[] = [],
  completeFixedTrees = false,
): DocumentOutline {
  const ranges = mergeSemanticRanges(
      [
        ...changedSemanticRanges(oldDoc, oldTree, doc, tree, changes, completeFixedTrees),
        ...extraRanges,
      ],
      doc.length,
    ),
    entries = collect(
      doc,
      tree,
      ranges,
      Math.min(parsedTo, tree.length),
      references,
      completeFixedTrees,
    );
  return new DocumentOutline(
    removeSemanticRanges(previous.ranges.map(changes), ranges, parsedTo).update({
      add: entries.headings,
      sort: true,
    }),
    removeSemanticRanges(previous.directories.map(changes), ranges, parsedTo).update({
      add: entries.directories,
      sort: true,
    }),
    ranges,
  );
}
