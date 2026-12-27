import { tr } from '../../shared/i18n';
import {
  Compartment,
  Prec,
  EditorState,
  StateEffect,
  StateField,
  type Extension,
} from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import {
  autocompletion,
  completionKeymap,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete';
import {
  Decoration,
  EditorView,
  ViewPlugin,
  showPanel,
  keymap,
  type DecorationSet,
  type Panel,
  type ViewUpdate,
} from '@codemirror/view';
import { IterMode, type SyntaxNode } from '@lezer/common';
import { codeLanguageRegistry } from './code-languages';
import { createMarkdownSupport } from './markdown-parser';
import { inputControls } from './input-controls';
import { inputOptions } from './input-options';
import { completionScope, guardedCompletion, completionOptionGuard } from './completion-guard';
import { enterPairedBlockTransaction } from './input-pairs';
import { syntaxControls } from './syntax-controls';
import { syntaxOptions, syntaxOptionsState } from './syntax-options';
import { formattingOptions, formattingOptionsState } from './formatting-options';
import { generationOptionsState } from './generation-options';
import {
  defaultFormattingOptions,
  type FormattingOptions,
} from '../../shared/markdown/formatting-options';
import {
  defaultSyntaxOptions,
  syntaxConfiguration,
  type SyntaxOptions,
} from '../../shared/markdown/syntax-options';

export interface CodeOptions {
  highlighting: boolean;
  lineNumbers: boolean;
}
export const setCodeOptions = StateEffect.define<Partial<CodeOptions>>();
export const codeOptions = StateField.define<CodeOptions>({
  create: () => ({ highlighting: true, lineNumbers: false }),
  update(previous, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setCodeOptions)) previous = { ...previous, ...effect.value };
    return previous;
  },
});
const grammar = new Compartment();
export function codeGrammar(
  enabled: boolean,
  options: SyntaxOptions = defaultSyntaxOptions,
  formatting: Readonly<FormattingOptions> = defaultFormattingOptions,
) {
  const extensions = syntaxConfiguration(options, formatting);
  return createMarkdownSupport({
    addKeymap: false,
    ...(extensions ? { extensions } : {}),
    ...(enabled ? { codeLanguages: codeLanguageRegistry.resolve } : {}),
  });
}
interface CodeContext {
  from: number;
  to: number;
  info: string;
  name: string;
}
function codeNode(
  state: EditorState,
  position = state.selection.main.head,
): SyntaxNode | undefined {
  let node: SyntaxNode | null = syntaxTree(state).cursorAt(
    position,
    -1,
    IterMode.IgnoreMounts,
  ).node;
  for (; node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return node;
    if (node.name === 'HTMLBlock' || node.name === 'Frontmatter') return;
  }
}
const codeContext = StateField.define<CodeContext | undefined>({
  create(state) {
    return context(state);
  },
  update(previous, transaction) {
    const next = context(transaction.state);
    return next?.from === previous?.from &&
      next?.to === previous?.to &&
      next?.info === previous?.info &&
      next?.name === previous?.name
      ? previous
      : next;
  },
});
function context(state: EditorState): CodeContext | undefined {
  const node = codeNode(state);
  if (!node) return;
  const info = node.getChild('CodeInfo');
  return {
    from: node.from,
    to: node.to,
    info: info ? state.doc.sliceString(info.from, info.to) : '',
    name: node.name,
  };
}
export function fenceLanguageCompletion(context: CompletionContext): CompletionResult | null {
  const node = codeNode(context.state, context.pos),
    mark = node?.getChild('CodeMark');
  if (
    !mark ||
    context.pos < mark.to ||
    context.state.doc.lineAt(mark.from).number !== context.state.doc.lineAt(context.pos).number
  )
    return null;
  const before = context.state.doc.sliceString(mark.to, context.pos);
  if (!/^[ \t]*[^\s`~]*$/.test(before)) return null;
  const query = /[^\s`~]*$/.exec(before)![0].toLowerCase();
  if (!context.explicit && !query) return null;
  const resolved = codeLanguageRegistry.resolve(query)?.name;
  const metadata = codeLanguageRegistry.metadata.filter(
    (language) =>
      !query ||
      language.name === resolved ||
      language.name.toLowerCase().includes(query) ||
      language.aliases.some((alias) => alias.includes(query)),
  );
  const options = metadata.map((language) => ({
    label: language.fence,
    displayLabel: language.name,
    type: 'type',
    detail: tr('代码语言'),
  }));
  if (!query || 'mermaid'.includes(query))
    options.unshift({
      label: 'mermaid',
      displayLabel: tr('Mermaid 图表'),
      type: 'type',
      detail: tr('图表源码'),
    });
  return { from: context.pos - query.length, options, filter: false };
}
function lineDecorations(view: EditorView): DecorationSet {
  const result = new Map<number, { number?: number }>(),
    doc = view.state.doc;
  const numbers = view.state.field(codeOptions).lineNumbers;
  for (const range of view.visibleRanges)
    syntaxTree(view.state).iterate({
      from: range.from,
      to: range.to,
      enter(node) {
        if (node.name === 'HTMLBlock' || node.name === 'Frontmatter') return false;
        if (node.name !== 'FencedCode' && node.name !== 'CodeBlock') return;
        const first = doc.lineAt(node.from),
          last = doc.lineAt(node.to),
          fenced = node.name === 'FencedCode';
        const marks = node.node.getChildren('CodeMark'),
          closed = fenced && marks.length === 2;
        const start = Math.max(first.number, doc.lineAt(Math.max(node.from, range.from)).number),
          end = Math.min(last.number, doc.lineAt(Math.min(node.to, range.to)).number);
        for (let number = start; number <= end; number++) {
          const body = !fenced || (number > first.number && (!closed || number < last.number));
          result.set(
            doc.line(number).from,
            numbers && body ? { number: number - first.number + (fenced ? 0 : 1) } : {},
          );
        }
        return false;
      },
    });
  return Decoration.set(
    [...result]
      .sort(([a], [b]) => a - b)
      .map(([from, line]) =>
        Decoration.line({
          attributes: {
            class: 'cm-code-line',
            ...(line.number !== undefined ? { 'data-code-line-number': String(line.number) } : {}),
          },
        }).range(from),
      ),
  );
}
export function codeEditing(blocked: (view: EditorView) => boolean): Extension {
  const frozen = (view: EditorView) => view.composing || view.compositionStarted || blocked(view);
  const completionBlocked = (view: EditorView) =>
    frozen(view) || view.state.readOnly || !view.state.facet(EditorView.editable);
  const guard = ViewPlugin.fromClass(
    class {
      private release: () => void;
      constructor(readonly view: EditorView) {
        this.release = codeLanguageRegistry.guard(() => frozen(view));
      }
      update() {
        codeLanguageRegistry.flush();
      }
      destroy() {
        this.release();
      }
    },
  );
  const lines = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      private dirty = false;
      constructor(readonly view: EditorView) {
        this.decorations = lineDecorations(view);
      }
      update(update: ViewUpdate) {
        const changed =
          update.docChanged ||
          update.viewportChanged ||
          syntaxTree(update.startState) !== syntaxTree(update.state) ||
          update.startState.field(codeOptions) !== update.state.field(codeOptions);
        if (frozen(this.view)) {
          this.decorations = this.decorations.map(update.changes);
          this.dirty ||= changed;
        } else if (changed || this.dirty) {
          this.decorations = lineDecorations(this.view);
          this.dirty = false;
        }
      }
    },
    { decorations: (value) => value.decorations },
  );
  class Tools implements Panel {
    dom = document.createElement('div');
    top = true;
    private language = document.createElement('span');
    private highlighting = document.createElement('input');
    private numbers = document.createElement('input');
    private status = document.createElement('span');
    private input?: ReturnType<typeof inputControls>;
    private syntax: ReturnType<typeof syntaxControls>;
    constructor(readonly view: EditorView) {
      this.dom.className = 'cm-code-tools';
      this.dom.setAttribute('role', 'group');
      this.dom.setAttribute('aria-label', tr('代码选项'));
      this.highlighting.type = this.numbers.type = 'checkbox';
      this.highlighting.setAttribute('aria-label', tr('代码高亮'));
      this.numbers.setAttribute('aria-label', tr('代码行号'));
      for (const [input, label] of [
        [this.highlighting, tr('高亮')],
        [this.numbers, tr('行号')],
      ] as const) {
        const wrapper = document.createElement('label');
        wrapper.append(input, label);
        this.dom.append(wrapper);
      }
      this.dom.prepend(this.language);
      this.dom.append(this.status);
      this.syntax = syntaxControls(
        view,
        () => frozen(view) || view.state.readOnly || !view.state.facet(EditorView.editable),
      );
      if (view.state.field(inputOptions, false)) {
        this.input = inputControls(
          view,
          () => frozen(view) || view.state.readOnly || !view.state.facet(EditorView.editable),
        );
        this.dom.append(this.input.dom);
      }
      this.dom.append(this.syntax.dom);
      this.status.setAttribute('role', 'status');
      this.highlighting.addEventListener('change', () =>
        this.change({ highlighting: this.highlighting.checked }),
      );
      this.numbers.addEventListener('change', () =>
        this.change({ lineNumbers: this.numbers.checked }),
      );
      this.sync();
    }
    private change(options: Partial<CodeOptions>) {
      if (!this.dom.isConnected || !this.view.dom.contains(this.dom) || frozen(this.view)) {
        this.sync();
        return;
      }
      this.view.dispatch({ effects: setCodeOptions.of(options) });
      this.view.focus();
    }
    private sync() {
      const options = this.view.state.field(codeOptions),
        active = this.view.state.field(codeContext),
        description = active ? codeLanguageRegistry.resolve(active.info) : null;
      if (this.highlighting.checked !== options.highlighting)
        this.highlighting.checked = options.highlighting;
      if (this.numbers.checked !== options.lineNumbers) this.numbers.checked = options.lineNumbers;
      const disabled = frozen(this.view);
      if (this.highlighting.disabled !== disabled) this.highlighting.disabled = disabled;
      if (this.numbers.disabled !== disabled) this.numbers.disabled = disabled;
      const label = tr('代码：') + (description?.name ?? tr('纯文本'));
      const status =
        active && codeLanguageRegistry.error(active.info) ? tr('语言模块未能加载，保留纯文本') : '';
      if (this.language.textContent !== label) this.language.textContent = label;
      if (this.status.textContent !== status) this.status.textContent = status;
    }
    update() {
      this.sync();
      this.input?.update();
      this.syntax.update();
    }
    destroy() {
      this.syntax.destroy();
    }
  }
  const tools = (view: EditorView) => new Tools(view);
  const completeFence = guardedCompletion(
    fenceLanguageCompletion,
    completionBlocked,
    enterPairedBlockTransaction,
  );
  return [
    syntaxOptionsState,
    formattingOptionsState,
    generationOptionsState,
    EditorState.transactionExtender.of((transaction) => {
      const before = transaction.startState.facet(syntaxOptions),
        after = transaction.state.facet(syntaxOptions),
        beforeFormatting = transaction.startState.facet(formattingOptions),
        afterFormatting = transaction.state.facet(formattingOptions),
        highlighting = transaction.state.field(codeOptions).highlighting;
      if (
        highlighting === transaction.startState.field(codeOptions).highlighting &&
        beforeFormatting.strict === afterFormatting.strict &&
        (before === after ||
          JSON.stringify(syntaxConfiguration(before)) ===
            JSON.stringify(syntaxConfiguration(after)))
      )
        return null;
      return { effects: grammar.reconfigure(codeGrammar(highlighting, after, afterFormatting)) };
    }),
    completionScope,
    autocompletion({
      defaultKeymap: false,
      addToOptions: [{ position: -1, render: completionOptionGuard(completionBlocked) }],
    }),
    Prec.highest(
      keymap.of(
        completionKeymap.map((binding) => ({
          ...binding,
          run: (view) => !completionBlocked(view) && !!binding.run?.(view),
        })),
      ),
    ),
    EditorState.languageData.of(() => [{ autocomplete: completeFence }]),
    grammar.of(codeGrammar(true)),
    codeOptions,
    codeContext,
    guard,
    lines,
    showPanel.of(tools),
  ];
}
