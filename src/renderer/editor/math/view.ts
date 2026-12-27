import { tr } from '../../../shared/i18n';
import { EditorSelection, type Extension } from '@codemirror/state';
import {
  EditorView,
  ViewPlugin,
  keymap,
  showPanel,
  type Panel,
  type ViewUpdate,
} from '@codemirror/view';
import { mathKey, type MathRequest, type MathResult } from '../../../shared/markdown/math-render';
import { mathLayoutChanged, mathState, setMathEngine, setMathNumbering } from '../math-state';
import { MathRenderer } from './client';
import { mathDOM } from './dom';
import { captureLayoutAnchor } from '../layout-anchor';

export function insertMath(view: EditorView): boolean {
  if (
    view.state.readOnly ||
    !view.state.facet(EditorView.editable) ||
    view.composing ||
    view.compositionStarted
  )
    return false;
  const selected = view.state.selection.main,
    body = view.state.sliceDoc(selected.from, selected.to) || 'x';
  const before = selected.from > view.state.doc.lineAt(selected.from).from ? '\n\n' : '';
  const after = selected.to < view.state.doc.lineAt(selected.to).to ? '\n\n' : '';
  const start = selected.from + before.length + 3;
  view.dispatch({
    changes: { from: selected.from, to: selected.to, insert: `${before}$$\n${body}\n$$${after}` },
    selection: EditorSelection.range(start, start + body.length),
    scrollIntoView: true,
    userEvent: 'input.math',
  });
  view.focus();
  return true;
}

interface Binding {
  key: string;
  request: MathRequest;
  document: object;
  identity: number;
  generation: number;
  result?: MathResult;
  applied: boolean;
}
export function mathRendering(blocked: (view: EditorView) => boolean): Extension {
  const frozen = (view: EditorView): boolean =>
    view.composing || view.compositionStarted || blocked(view);
  class Rendering {
    renderer = new MathRenderer();
    private bindings = new Map<HTMLElement, Binding>();
    private timer?: ReturnType<typeof setTimeout>;
    private generation = 0;
    private destroyed = false;
    constructor(readonly view: EditorView) {
      this.schedule();
    }
    update(update: ViewUpdate): void {
      if (
        update.state.field(mathState).engine !== update.startState.field(mathState).engine ||
        update.state.field(mathState).documentIdentity !==
          update.startState.field(mathState).documentIdentity
      ) {
        this.generation++;
        this.renderer.destroy();
        this.renderer = new MathRenderer();
        this.bindings.clear();
      }
      if (
        update.transactions.some((transaction) =>
          transaction.effects.some((effect) => effect.is(mathLayoutChanged)),
        ) &&
        !frozen(this.view)
      )
        this.apply();
      this.schedule();
    }
    private expression(element: HTMLElement) {
      if (!element.isConnected || !this.view.contentDOM.contains(element)) return;
      try {
        const block = element.closest<HTMLElement>('.cm-md-block');
        const position =
          block && element.dataset.mathRelativeFrom !== undefined
            ? this.view.posAtDOM(block, 0) + Number(element.dataset.mathRelativeFrom)
            : this.view.posAtDOM(element, 0);
        const expression = this.view.state.field(mathState).index.expressionAt(position);
        if (
          expression &&
          expression.tex === element.dataset.mathTex &&
          expression.display === (element.dataset.mathDisplay === 'true')
        )
          return expression;
      } catch {
        /* A replaced CM tile has no current source mapping. */
      }
    }
    private valid(element: HTMLElement, binding: Binding): boolean {
      const state = this.view.state.field(mathState),
        expression = this.expression(element);
      return (
        !this.destroyed &&
        binding.generation === this.generation &&
        binding.document === state.documentIdentity &&
        binding.request.engine === state.engine &&
        expression?.identity === binding.identity &&
        expression.tex === binding.request.tex &&
        expression.display === binding.request.display
      );
    }
    private schedule(): void {
      if (this.destroyed || this.timer !== undefined) return;
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.scan();
      }, 0);
    }
    private scan(): void {
      if (this.destroyed) return;
      for (const [element, binding] of this.bindings)
        if (!this.valid(element, binding)) this.bindings.delete(element);
      const state = this.view.state.field(mathState);
      const elements = this.view.contentDOM.querySelectorAll<HTMLElement>('.cm-math');
      const wanted = new Set<string>();
      for (const element of elements) {
        const expression = this.expression(element);
        if (expression) wanted.add(mathKey({ ...expression, engine: state.engine }));
      }
      const selected = state.index.expressionAt(this.view.state.selection.main.head);
      if (selected) wanted.add(mathKey({ ...selected, engine: state.engine }));
      this.renderer.retain(wanted);
      for (const element of elements) {
        const expression = this.expression(element);
        if (!expression) continue;
        const request = { tex: expression.tex, display: expression.display, engine: state.engine },
          key = mathKey(request);
        const old = this.bindings.get(element);
        if (
          old?.key === key &&
          old.document === state.documentIdentity &&
          old.identity === expression.identity
        )
          continue;
        const binding: Binding = {
          key,
          request,
          document: state.documentIdentity,
          identity: expression.identity,
          generation: this.generation,
          applied: false,
        };
        this.bindings.set(element, binding);
        void this.renderer.request(request).then((result) => {
          if (!this.valid(element, binding) || this.bindings.get(element) !== binding) return;
          binding.result = result;
          this.schedule();
        });
      }
      // A result arriving during composition is cached only. Reconciliation or
      // the next safe view update schedules its first DOM commit.
      if (
        !frozen(this.view) &&
        [...this.bindings.values()].some((binding) => binding.result && !binding.applied)
      )
        this.view.dispatch({ effects: mathLayoutChanged.of(undefined) });
      else if (!frozen(this.view)) this.numbers();
    }
    private apply(): void {
      for (const [element, binding] of this.bindings) {
        if (!binding.result || binding.applied || !this.valid(element, binding)) continue;
        const content = element.querySelector<HTMLElement>('.cm-math-content');
        if (!content) continue;
        if (binding.result.ok) {
          content.replaceChildren(mathDOM(element.ownerDocument, binding.result.nodes));
          element.dataset.mathStatus = 'ready';
          element.dataset.mathEngine = binding.request.engine;
          element.title = tr('公式；进入此处编辑 TeX 源码');
        } else {
          content.textContent = binding.request.tex;
          element.dataset.mathStatus = 'error';
          element.title = tr('公式错误：{0}；进入此处修正源码', tr(binding.result.error));
        }
        binding.applied = true;
      }
      this.numbers();
    }
    private numbers(): void {
      const state = this.view.state.field(mathState);
      for (const [element, binding] of this.bindings) {
        if (!this.valid(element, binding)) continue;
        const number = element.querySelector<HTMLElement>('.cm-math-number');
        if (!number) continue;
        const ordinal =
          state.numbering && binding.request.display
            ? state.index.number(binding.identity)
            : undefined;
        number.hidden = ordinal === undefined;
        const label = ordinal === undefined ? '' : `(${ordinal})`;
        if (number.textContent !== label) number.textContent = label;
      }
    }
    destroy(): void {
      this.destroyed = true;
      clearTimeout(this.timer);
      this.renderer.destroy();
      this.bindings.clear();
    }
  }
  const plugin = ViewPlugin.fromClass(Rendering);
  class Tools implements Panel {
    readonly dom: HTMLDivElement;
    readonly top = true;
    private engine: HTMLSelectElement;
    private numbering: HTMLInputElement;
    private status: HTMLSpanElement;
    private copies: HTMLButtonElement[] = [];
    constructor(readonly view: EditorView) {
      const document = view.dom.ownerDocument;
      this.dom = document.createElement('div');
      this.dom.className = 'cm-math-tools';
      this.dom.setAttribute('role', 'toolbar');
      this.dom.setAttribute('aria-label', tr('公式工具'));
      this.engine = document.createElement('select');
      this.engine.setAttribute('aria-label', tr('公式渲染引擎'));
      for (const [value, label] of [
        ['katex', 'KaTeX'],
        ['mathjax', 'MathJax'],
      ]) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        this.engine.append(option);
      }
      this.engine.addEventListener('change', () => {
        if (!frozen(view))
          view.dispatch({
            effects: [
              ...captureLayoutAnchor(view),
              setMathEngine.of(this.engine.value === 'mathjax' ? 'mathjax' : 'katex'),
            ],
          });
        this.sync();
      });
      this.numbering = document.createElement('input');
      this.numbering.type = 'checkbox';
      this.numbering.setAttribute('aria-label', tr('公式自动编号'));
      this.numbering.addEventListener('change', () => {
        if (!frozen(view))
          view.dispatch({
            effects: [...captureLayoutAnchor(view), setMathNumbering.of(this.numbering.checked)],
          });
        this.sync();
      });
      const label = document.createElement('label');
      label.append(this.numbering, tr('自动编号'));
      this.dom.append(tr('公式 '), this.engine, label);
      for (const [action, text] of [
        ['insert', tr('插入公式')],
        ['tex', tr('复制 TeX')],
        ['mathml', tr('复制 MathML')],
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = text;
        button.addEventListener('mousedown', (event) => event.preventDefault());
        button.addEventListener('click', () => {
          if (action === 'insert') {
            if (!frozen(view)) insertMath(view);
          } else void this.copy(action);
        });
        if (action !== 'insert') this.copies.push(button);
        else button.title = tr('插入块公式 (Ctrl+Shift+M)');
        this.dom.append(button);
      }
      this.status = document.createElement('span');
      this.status.setAttribute('role', 'status');
      this.dom.append(this.status);
      this.sync();
    }
    update(): void {
      this.sync();
    }
    private sync(): void {
      const state = this.view.state.field(mathState),
        disabled = frozen(this.view);
      if (this.engine.value !== state.engine) this.engine.value = state.engine;
      if (this.engine.disabled !== disabled) this.engine.disabled = disabled;
      if (this.numbering.checked !== state.numbering) this.numbering.checked = state.numbering;
      if (this.numbering.disabled !== disabled) this.numbering.disabled = disabled;
      const copyDisabled =
        disabled || !state.index.expressionAt(this.view.state.selection.main.head);
      for (const button of this.copies)
        if (button.disabled !== copyDisabled) button.disabled = copyDisabled;
    }
    private async copy(format: string): Promise<void> {
      const view = this.view,
        state = view.state.field(mathState),
        source = state.index.expressionAt(view.state.selection.main.head);
      if (frozen(view) || !source) return;
      const result =
        format === 'tex'
          ? undefined
          : await view.plugin(plugin)?.renderer.request({
              tex: source.tex,
              display: source.display,
              engine: state.engine,
            });
      const current = view.state.field(mathState),
        selected = current.index.expressionAt(view.state.selection.main.head);
      if (
        !this.dom.isConnected ||
        frozen(view) ||
        current.documentIdentity !== state.documentIdentity ||
        current.engine !== state.engine ||
        selected?.identity !== source.identity ||
        selected.tex !== source.tex
      )
        return;
      const text = format === 'tex' ? source.tex : result?.ok ? result.mathml : undefined;
      if (!text) {
        this.status.textContent = tr('公式有误，无法复制 MathML');
        return;
      }
      try {
        const copied = await window.desktop.writeClipboard(text);
        if (this.dom.isConnected)
          this.status.textContent = copied.ok ? tr('已复制') : copied.error.message;
      } catch {
        if (this.dom.isConnected) this.status.textContent = tr('复制失败');
      }
    }
  }
  return [
    plugin,
    showPanel.of((view) => new Tools(view)),
    keymap.of([{ key: 'Mod-Shift-m', run: (view) => !frozen(view) && insertMath(view) }]),
  ];
}
