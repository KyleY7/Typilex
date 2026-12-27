import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { IterMode, type Tree } from '@lezer/common';
import { MarkdownParser } from '@lezer/markdown';
import { CompletionContext } from '@codemirror/autocomplete';
import { codeEditing, codeOptions, setCodeOptions } from '../../src/renderer/editor/code-editing';
import { inputAssist } from '../../src/renderer/editor/input-assist';
import { emojiCompletion } from '../../src/renderer/editor/emoji-completion';
import { completionScope, guardedCompletion } from '../../src/renderer/editor/completion-guard';
import type { EditorView } from '@codemirror/view';
import { diagramState, setDiagramsEnabled } from '../../src/renderer/editor/diagram-state';
import {
  livePreview,
  previewState,
  setPreviewComposing,
} from '../../src/renderer/editor/live-preview/runtime';
import { setSyntaxOptions, syntaxOptions } from '../../src/renderer/editor/syntax-options';
import {
  defaultSyntaxOptions,
  syntaxFeatures,
  syntaxConfiguration,
  updateSyntaxOptions,
  isControlledInlineConfiguration,
  type SyntaxFeature,
} from '../../src/shared/markdown/syntax-options';
import {
  createMarkdownSupport,
  isFixedMarkdownGrammar,
  inlineParserCacheStats,
} from '../../src/renderer/editor/markdown-parser';
import { defaultFormattingOptions } from '../../src/shared/markdown/formatting-options';
import { tablePasteTransaction } from '../../src/renderer/editor/table-paste';

function state(source: string) {
  const value = EditorState.create({
    doc: source,
    selection: EditorSelection.cursor(source.length),
    extensions: [codeEditing(() => false), inputAssist(() => false), livePreview()],
  });
  ensureSyntaxTree(value, value.doc.length, 1000);
  return value;
}
function names(value: EditorState): string[] {
  const result: string[] = [];
  syntaxTree(value).iterate({
    mode: IterMode.IgnoreMounts,
    enter: (node) => {
      result.push(node.name);
    },
  });
  return result;
}
const samples: Array<[SyntaxFeature, string, string]> = [
  ['tables', '| A | B |\n| - | - |\n| a | b |\n\nend', 'Table'],
  ['tasks', '- [ ] todo\n\nend', 'Task'],
  ['strikethrough', 'a ~~b~~ c\n\nend', 'Strikethrough'],
  ['fencedCode', '```js\nvalue\n```\n\nend', 'FencedCode'],
  [
    'autolinks',
    'https://example.test www.example.test <https://example.test> <me@example.test>\n\nend',
    'URL',
  ],
  ['inlineMath', 'a $x^2$ b\n\nend', 'InlineMath'],
  ['blockMath', '$$\nx^2\n$$\n\nend', 'BlockMath'],
  ['subscript', 'H~2~O\n\nend', 'Subscript'],
  ['superscript', 'x^2^\n\nend', 'Superscript'],
  ['highlight', 'a ==text== b\n\nend', 'Highlight'],
  ['footnotes', 'text[^n]\n\n[^n]: note\n\nend', 'FootnoteDefinition'],
  ['toc', '[TOC]\n\n# Heading\n\nend', 'TableOfContents'],
  ['frontmatter', '---\ntitle: Hello\n---\n\nend', 'Frontmatter'],
  ['emoji', ':smile:\n\nend', 'Emoji'],
  ['references', '[link][r]\n\n[r]: /path\n\nend', 'LinkReference'],
  ['horizontalRules', '---\n\nend', 'HorizontalRule'],
  ['html', '<b>body</b>\n\nend', 'HTMLTag'],
];

describe('per-document syntax configuration', () => {
  it('allows only immutable in-app plans to reuse the inline alphabet proof, keeping full parse and presentation proof disabled', () => {
    const options = updateSyntaxOptions(defaultSyntaxOptions, {
      tables: false,
      html: false,
      autolinks: false,
    });
    const plan = syntaxConfiguration(options, { ...defaultFormattingOptions, strict: false })!;
    expect(isControlledInlineConfiguration(plan)).toBe(true);
    const parser = createMarkdownSupport({ extensions: plan }).language.parser as MarkdownParser;
    expect(inlineParserCacheStats(parser)?.enabled).toBe(true);
    expect(isFixedMarkdownGrammar(parser)).toBe(false);
    expect(Object.isFrozen(plan)).toBe(true);
    expect(() => (plan.remove as string[]).push('Emphasis')).toThrow();
    expect(() => {
      (plan.parseInline![0] as { parse: unknown }).parse = () => -1;
    }).toThrow();
    expect(() => {
      (plan.parseBlock![0] as { parse: unknown }).parse = () => false;
    }).toThrow();
  });
  it('bypasses an unsigned clone or arbitrary custom parser that interprets ordinary letters', () => {
    const plan = syntaxConfiguration(updateSyntaxOptions(defaultSyntaxOptions, { tables: false }))!;
    expect(isControlledInlineConfiguration({ ...plan })).toBe(false);
    const custom = {
      ...plan,
      defineNodes: ['CustomWord'],
      parseInline: [
        ...(plan.parseInline ?? []),
        {
          name: 'CustomWord',
          parse(context: import('@lezer/markdown').InlineContext, next: number, position: number) {
            return next === 120
              ? context.addElement(context.elt('CustomWord', position, position + 1))
              : -1;
          },
        },
      ],
    };
    const parser = createMarkdownSupport({ extensions: custom }).language.parser as MarkdownParser;
    expect(inlineParserCacheStats(parser)?.enabled).toBe(false);
    expect(parser.parse('x').toString()).toContain('CustomWord');
  });
  it('matches the delegated parser with exact node ranges across 512 controlled option/text combinations', () => {
    const snapshot = (tree: Tree) => {
      const rows: Array<[string, number, number]> = [];
      tree.iterate({
        mode: IterMode.IgnoreMounts,
        enter(node) {
          rows.push([node.name, node.from, node.to]);
        },
      });
      return rows;
    };
    const texts = [
      'plain words "quote" -- ...',
      '中文 é Ψ العربية 12.',
      'www.example.test',
      'a@b.test',
      ':smile:',
      '#Heading\nword',
      '==highlight== H~2~O x^2^',
      '<b title="x">body</b>',
    ];
    for (let mask = 0; mask < 64; mask++) {
      const patch = Object.fromEntries(
        syntaxFeatures.map(([key], index) => [key, !!(mask & (1 << (index % 6)))]),
      );
      patch.tables = false;
      const plan = syntaxConfiguration(updateSyntaxOptions(defaultSyntaxOptions, patch), {
        ...defaultFormattingOptions,
        strict: !(mask & 32),
      })!;
      const controlled = createMarkdownSupport({ extensions: plan }).language.parser;
      const delegated = createMarkdownSupport({ extensions: [plan] }).language.parser;
      expect(inlineParserCacheStats(controlled as MarkdownParser)?.enabled).toBe(true);
      expect(inlineParserCacheStats(delegated as MarkdownParser)?.enabled).toBe(false);
      for (const text of texts)
        expect(snapshot(controlled.parse(text)), `mask ${mask}: ${text}`).toEqual(
          snapshot(delegated.parse(text)),
        );
    }
  });
  it('matches a fresh complete state across 300 seeded syntax changes and edits', () => {
    const source = samples.map(([, source]) => source).join('\n\n') + '\n\n> [!TIP]\n> body\n\nend';
    let current = state(source),
      seed = 0x5a17;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    for (let step = 0; step < 300; step++) {
      const key = syntaxFeatures[random() % syntaxFeatures.length]![0];
      current = current.update({
        effects: setSyntaxOptions.of({ [key]: !current.facet(syntaxOptions)[key] }),
      }).state;
      if (step % 3 === 0) {
        const from = random() % (current.doc.length + 1);
        current = current.update({
          changes: { from, insert: ['x', '\n', '*', '😀'][random() % 4]! },
        }).state;
      }
      const fresh = state(current.doc.toString()).update({
        effects: setSyntaxOptions.of(current.facet(syntaxOptions)),
        selection: current.selection,
      }).state;
      expect(current.field(previewState).decisions, `step ${step}: ${key}`).toEqual(
        fresh.field(previewState).decisions,
      );
      expect(names(current), `grammar ${step}`).toEqual(names(fresh));
    }
  });
  for (const [key, source, node] of samples) {
    it(`${key} disables the actual grammar and restores it without changing source or selection`, () => {
      const before = state(source);
      expect(names(before)).toContain(node);
      const disabled = before.update({ effects: setSyntaxOptions.of({ [key]: false }) }).state;
      expect(names(disabled)).not.toContain(node);
      expect(disabled.doc).toBe(before.doc);
      expect(disabled.selection.eq(before.selection, true)).toBe(true);
      const enabled = disabled.update({ effects: setSyntaxOptions.of({ [key]: true }) }).state;
      expect(names(enabled)).toContain(node);
      expect(enabled.doc).toBe(before.doc);
      expect(enabled.facet(syntaxOptions)[key]).toBe(true);
    });
  }
  it('does not remove explicit links or safe HTML when automatic links are disabled', () => {
    const before = state(
      '<https://example.test> <a@example.test> [yes](/path) <kbd>Ctrl</kbd>\n\nend',
    );
    const after = before.update({ effects: setSyntaxOptions.of({ autolinks: false }) }).state;
    expect(names(after)).not.toContain('Autolink');
    expect(names(after)).toContain('Link');
    expect(names(after)).toContain('HTMLTag');
    const styles = after.field(previewState).decisions.styleMarks;
    expect(styles.some((mark) => mark.href === '/path')).toBe(true);
    expect(styles.some((mark) => mark.style === 'keyboard')).toBe(true);
  });
  it('disables HTML blocks as well as inline tags', () => {
    const before = state('<div>\nbody\n</div>\n\nend');
    expect(names(before)).toContain('HTMLBlock');
    expect(
      names(before.update({ effects: setSyntaxOptions.of({ html: false }) }).state),
    ).not.toContain('HTMLBlock');
  });
  it('disables quoted HTML attributes and comments while retaining angle autolinks independently', () => {
    const before = state(
      '<b title="a > b">body</b> <!-- note --> <?pi?> <![CDATA[plain]]> <https://example.test> <me@example.test>\n\nend',
    );
    const after = before.update({ effects: setSyntaxOptions.of({ html: false }) }).state;
    expect(names(after)).not.toContain('HTMLTag');
    expect(names(after)).not.toContain('Comment');
    expect(names(after)).not.toContain('ProcessingInstruction');
    expect(names(after).filter((name) => name === 'Autolink')).toHaveLength(2);
    expect(after.field(previewState).decisions.styleMarks.filter((mark) => mark.href)).toHaveLength(
      2,
    );
  });
  it('disables all angle autolinks recognized by the pinned parser, including unusual URI characters', () => {
    const before = state('<https:a<b> <mailto:me@example.test> <x.y://a>\n\nend');
    expect(names(before)).toContain('Autolink');
    const after = before.update({ effects: setSyntaxOptions.of({ autolinks: false }) }).state;
    expect(names(after)).not.toContain('Autolink');
  });
  it('keeps disabled syntax when code highlighting is toggled', () => {
    let value = state('==text== :smile:\n\nend');
    value = value.update({
      effects: setSyntaxOptions.of({ highlight: false, emoji: false }),
    }).state;
    for (const highlighting of [false, true]) {
      value = value.update({ effects: setCodeOptions.of({ highlighting }) }).state;
      expect(value.field(codeOptions).highlighting).toBe(highlighting);
      expect(names(value)).not.toContain('Highlight');
      expect(names(value)).not.toContain('Emoji');
    }
  });
  it('rebuilds distant reference and footnote semantics after disabling and re-enabling their grammars', () => {
    const before = state('[ref][r] text[^n]\n\n[r]: /path\n\n[^n]: note\n\nend');
    const initial = before.field(previewState).decisions;
    expect(initial.styleMarks.some((mark) => mark.href === '/path')).toBe(true);
    expect(initial.inlineWidgets.some((widget) => widget.kind === 'footnote')).toBe(true);
    const disabled = before.update({
      effects: setSyntaxOptions.of({ references: false, footnotes: false }),
    }).state;
    expect(
      disabled.field(previewState).decisions.styleMarks.some((mark) => mark.href === '/path'),
    ).toBe(false);
    expect(
      disabled
        .field(previewState)
        .decisions.inlineWidgets.some((widget) => widget.kind === 'footnote'),
    ).toBe(false);
    const restored = disabled.update({
      effects: setSyntaxOptions.of({ references: true, footnotes: true }),
    }).state;
    expect(restored.field(previewState).decisions).toEqual(initial);
  });
  it('disables callout headers and accents while retaining the original quote semantics', () => {
    const before = state('> [!NOTE]\n> body\n>\n> more\n\nend');
    expect(before.field(previewState).decisions.blockWidgets.some((widget) => widget.callout)).toBe(
      true,
    );
    const disabled = before.update({ effects: setSyntaxOptions.of({ callouts: false }) }).state;
    expect(
      disabled.field(previewState).decisions.blockWidgets.some((widget) => widget.callout),
    ).toBe(false);
    expect(
      disabled.field(previewState).decisions.blockWidgets.some((widget) => widget.kind === 'quote'),
    ).toBe(true);
    expect(disabled.doc).toBe(before.doc);
  });
  it('disables diagram work and previews without changing ordinary code grammar or a separate service choice', () => {
    const before = state('```mermaid\nflowchart TD\nA-->B\n```\n\nend');
    expect(
      before.field(previewState).decisions.blockWidgets.some((widget) => widget.kind === 'diagram'),
    ).toBe(true);
    const disabled = before.update({ effects: setSyntaxOptions.of({ diagrams: false }) }).state;
    expect(disabled.field(diagramState).enabled).toBe(false);
    expect(
      disabled
        .field(previewState)
        .decisions.blockWidgets.some((widget) => widget.kind === 'diagram'),
    ).toBe(false);
    expect(names(disabled)).toContain('FencedCode');
    let restored = disabled.update({ effects: setSyntaxOptions.of({ diagrams: true }) }).state;
    expect(restored.field(diagramState).enabled).toBe(true);
    restored = restored.update({ effects: setDiagramsEnabled.of(false) }).state;
    restored = restored.update({ effects: setSyntaxOptions.of({ diagrams: false }) }).state;
    restored = restored.update({ effects: setSyntaxOptions.of({ diagrams: true }) }).state;
    expect(restored.field(diagramState).enabled).toBe(false);
  });
  it('prevents both automatic and explicit Emoji completion and invalidates an already captured completion scope', () => {
    const before = state(':smi'),
      scope = before.field(completionScope);
    expect(emojiCompletion(new CompletionContext(before, before.doc.length, true))).not.toBeNull();
    const after = before.update({ effects: setSyntaxOptions.of({ emoji: false }) }).state;
    expect(emojiCompletion(new CompletionContext(after, after.doc.length, true))).toBeNull();
    expect(emojiCompletion(new CompletionContext(after, after.doc.length, false))).toBeNull();
    expect(after.field(completionScope)).not.toBe(scope);
  });
  it('rejects the actual previously captured completion callback after the syntax is disabled', () => {
    const before = state(':smi'),
      result = guardedCompletion(
        emojiCompletion,
        () => false,
      )(new CompletionContext(before, before.doc.length, true))!;
    const chosen = result.options.find((option) => option.label === ':smile:')!;
    const after = before.update({ effects: setSyntaxOptions.of({ emoji: false }) }).state;
    let calls = 0;
    const view = {
      state: after,
      dispatch: () => {
        calls++;
      },
    } as unknown as EditorView;
    if (typeof chosen.apply !== 'function') throw new Error('Missing guarded apply');
    chosen.apply(view, chosen, result.from, result.to ?? before.doc.length);
    expect(calls).toBe(0);
  });
  it('lets structured table clipboard input fall back to native text when tables are disabled', () => {
    const before = state('end'),
      data = { rows: [['a', 'b']], alignments: [null, null] } as const;
    const after = before.update({ effects: setSyntaxOptions.of({ tables: false }) }).state;
    expect(
      tablePasteTransaction(after, {
        rows: data.rows.map((row) => [...row]),
        alignments: [...data.alignments],
      }),
    ).toEqual({ kind: 'none' });
  });
  it('freezes old presentation during composition and reconciles the new preferences on commit', () => {
    const before = state('==text==\n\nend'),
      initial = before.field(previewState).decisions;
    let value = before.update({ effects: setPreviewComposing.of(true) }).state;
    value = value.update({ effects: setSyntaxOptions.of({ highlight: false }) }).state;
    expect(value.field(previewState).decisions).toEqual(initial);
    value = value.update({ effects: setPreviewComposing.of(false) }).state;
    expect(
      value.field(previewState).decisions.styleMarks.some((mark) => mark.style === 'highlight'),
    ).toBe(false);
    expect(value.doc).toBe(before.doc);
  });
  it('retains the fixed-grammar proof only for the default parser, and ignores invalid setting values', () => {
    expect(syntaxConfiguration(defaultSyntaxOptions)).toBeUndefined();
    expect(isFixedMarkdownGrammar(createMarkdownSupport().language.parser)).toBe(true);
    const disabled = updateSyntaxOptions(defaultSyntaxOptions, { tables: false });
    expect(
      isFixedMarkdownGrammar(
        createMarkdownSupport({ extensions: syntaxConfiguration(disabled) }).language.parser,
      ),
    ).toBe(false);
    expect(updateSyntaxOptions(disabled, { tables: false })).toBe(disabled);
    expect(
      updateSyntaxOptions(disabled, { tables: 'bad', __proto__: { emoji: false } } as never),
    ).toBe(disabled);
    expect(defaultSyntaxOptions.tables).toBe(true);
  });
});
