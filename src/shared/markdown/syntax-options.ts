import {
  parser as commonmarkParser,
  type InlineContext,
  type MarkdownConfig,
} from '@lezer/markdown';
import { defaultFormattingOptions, type FormattingOptions } from './formatting-options';
import { looseHeadingSyntax } from './loose-heading-syntax';
const controlledInlineConfigurations = new WeakSet<object>();
/** Only immutable plans made by this module may reuse the fixed inline-alphabet proof. */
export function isControlledInlineConfiguration(value: unknown): boolean {
  return !!value && typeof value === 'object' && controlledInlineConfigurations.has(value);
}

const angleAutolinkType = commonmarkParser.nodeSet.types.find(
  (type) => type.name === 'Autolink',
)!.id;
const htmlTypes = new Set(
  commonmarkParser.nodeSet.types
    .filter((type) => ['HTMLTag', 'Comment', 'ProcessingInstruction'].includes(type.name))
    .map((type) => type.id),
);
const anglePrefix = /(?:[a-z][a-z\d+.-]*:|[^\s<>@]+@)/iy;
function tagEnd(context: InlineContext, position: number): number | undefined {
  const start = position - context.offset;
  for (const [prefix, closing] of [
    ['<!--', '-->'],
    ['<![CDATA[', ']]>'],
    ['<?', '?>'],
  ] as const)
    if (context.text.startsWith(prefix, start)) {
      const end = context.text.indexOf(closing, start + prefix.length);
      return end < 0 ? undefined : context.offset + end + closing.length;
    }
  let quote = 0;
  for (let at = position + 1; at < context.end; at++) {
    const character = context.char(at);
    if (quote) {
      if (character === quote) quote = 0;
    } else if (character === 34 || character === 39) quote = character;
    else if (character === 62) return at + 1;
    else if (character === 60) return;
  }
}
const literalHTMLTags: NonNullable<MarkdownConfig['parseInline']>[number] = {
  name: 'LiteralHTMLTag',
  before: 'HTMLTag',
  parse(context, next, position) {
    if (next !== 60) return -1;
    const to = tagEnd(context, position);
    if (to === undefined) return -1;
    return commonmarkParser
      .parseInline(context.slice(position, to), position)
      .some(
        (element) => htmlTypes.has(element.type) && element.from === position && element.to === to,
      )
      ? to
      : -1;
  },
};
const literalAngleAutolinks: NonNullable<MarkdownConfig['parseInline']>[number] = {
  name: 'LiteralAngleAutolink',
  before: 'HTMLTag',
  parse(context, next, position) {
    if (next !== 60) return -1;
    anglePrefix.lastIndex = position - context.offset + 1;
    if (!anglePrefix.test(context.text)) return -1;
    let closing = position + 1;
    for (; closing < context.end && context.char(closing) !== 62; closing++)
      if (context.char(closing) <= 32) return -1;
    if (closing === context.end) return -1;
    const to = closing + 1,
      raw = context.slice(position, to);
    const elements = commonmarkParser.parseInline(raw, position);
    return elements.some(
      (element) =>
        element.type === angleAutolinkType && element.from === position && element.to === to,
    )
      ? to
      : -1;
  },
};

export const syntaxFeatures = [
  ['tables', '表格', ['Table']],
  ['tasks', '任务列表', ['TaskList']],
  ['strikethrough', '删除线', ['Strikethrough']],
  ['fencedCode', '围栏代码', ['FencedCode']],
  ['autolinks', '自动链接', ['Autolink']],
  ['inlineMath', '行内公式', ['InlineMath']],
  ['blockMath', '块公式', ['BlockMath']],
  ['subscript', '下标', ['Subscript']],
  ['superscript', '上标', ['Superscript']],
  ['highlight', '高亮', ['Highlight']],
  ['footnotes', '脚注', ['FootnoteDefinition', 'FootnoteReference']],
  ['toc', '目录', ['TableOfContents']],
  ['frontmatter', 'YAML 元数据', ['Frontmatter']],
  ['emoji', 'Emoji 语法', ['Emoji']],
  ['references', '引用链接', ['LinkReference', 'ReferenceEnd']],
  ['horizontalRules', '分隔线', ['HorizontalRule']],
  ['html', 'HTML 行内样式与块', ['HTMLBlock']],
  ['diagrams', 'Mermaid 与 ZenUML', []],
  ['callouts', '提示块', []],
] as const;
export type SyntaxFeature = (typeof syntaxFeatures)[number][0];
export type SyntaxOptions = Readonly<Record<SyntaxFeature, boolean>>;
export const defaultSyntaxOptions: SyntaxOptions = Object.freeze(
  Object.fromEntries(syntaxFeatures.map(([key]) => [key, true])) as Record<SyntaxFeature, boolean>,
);
export function updateSyntaxOptions(
  previous: SyntaxOptions,
  patch: Partial<Record<SyntaxFeature, boolean>>,
): SyntaxOptions {
  const next = { ...previous };
  let changed = false;
  for (const [key] of syntaxFeatures)
    if (
      Object.hasOwn(patch, key) &&
      typeof patch[key] === 'boolean' &&
      patch[key] !== previous[key]
    ) {
      next[key] = patch[key]!;
      changed = true;
    }
  return changed ? Object.freeze(next) : previous;
}
/** A pure grammar plan, shared by editor and future export consumers. */
export function syntaxConfiguration(
  options: SyntaxOptions,
  formatting: Readonly<FormattingOptions> = defaultFormattingOptions,
): MarkdownConfig | undefined {
  const remove = syntaxFeatures.flatMap(([key, , parsers]) => (options[key] ? [] : [...parsers]));
  if (!remove.length && formatting.strict) return;
  const configuration: MarkdownConfig = Object.freeze({
    remove: Object.freeze(remove),
    parseInline: Object.freeze(
      [
        ...(!options.autolinks ? [literalAngleAutolinks] : []),
        ...(!options.html ? [literalHTMLTags] : []),
      ].map((parser) => Object.freeze(parser)),
    ),
    ...(!formatting.strict ? { parseBlock: looseHeadingSyntax.parseBlock } : {}),
  });
  controlledInlineConfigurations.add(configuration);
  return configuration;
}
