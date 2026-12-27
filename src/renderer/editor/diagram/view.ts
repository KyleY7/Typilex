import { tr } from '../../../shared/i18n';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import type { DiagramResult } from '../../../shared/markdown/diagram-render';
import type { DiagramExpression } from '../../../shared/markdown/diagram-source';
import { diagramLayoutChanged, diagramState } from '../diagram-state';
import { diagramDOM } from './dom';
interface Entry {
  code: string;
  result?: DiagramResult;
  size: number;
}
interface Binding {
  identity: number;
  code: string;
  document: object;
  applied: boolean;
}
export function diagramRendering(blocked: (view: EditorView) => boolean) {
  const frozen = (view: EditorView) => view.composing || view.compositionStarted || blocked(view);
  return ViewPlugin.fromClass(
    class {
      private cache = new Map<string, Entry>();
      private bindings = new Map<HTMLElement, Binding>();
      private timer?: ReturnType<typeof setTimeout>;
      private destroyed = false;
      private cacheSize = 0;
      constructor(readonly view: EditorView) {
        this.schedule();
      }
      update(update: ViewUpdate): void {
        if (
          update.startState.field(diagramState).documentIdentity !==
          update.state.field(diagramState).documentIdentity
        ) {
          this.cache.clear();
          this.cacheSize = 0;
          this.bindings.clear();
        }
        if (
          !frozen(this.view) &&
          update.transactions.some((transaction) =>
            transaction.effects.some((effect) => effect.is(diagramLayoutChanged)),
          )
        )
          this.apply();
        this.schedule();
      }
      private source(element: HTMLElement): DiagramExpression | undefined {
        if (!element.isConnected || !this.view.contentDOM.contains(element)) return;
        const wrapper = element.closest<HTMLElement>('.cm-md-block-diagram');
        if (!wrapper) return;
        try {
          const position =
              this.view.posAtDOM(wrapper, 0) + Number(element.dataset.diagramRelativeFrom),
            expression = this.view.state.field(diagramState).index.expressionAt(position);
          if (expression?.code === element.dataset.diagramCode) return expression;
        } catch {
          /* stale tile */
        }
      }
      private valid(element: HTMLElement, binding: Binding): boolean {
        const state = this.view.state.field(diagramState),
          expression = this.source(element);
        return (
          !this.destroyed &&
          state.enabled &&
          binding.document === state.documentIdentity &&
          binding.identity === expression?.identity &&
          binding.code === expression.code
        );
      }
      private schedule(): void {
        if (this.destroyed || this.timer !== undefined) return;
        this.timer = setTimeout(() => {
          this.timer = undefined;
          this.scan();
        }, 0);
      }
      private request(code: string): Entry {
        const cached = this.cache.get(code);
        if (cached) {
          this.cache.delete(code);
          this.cache.set(code, cached);
          return cached;
        }
        const entry: Entry = { code, size: code.length };
        this.cache.set(code, entry);
        this.cacheSize += entry.size;
        void window.desktop
          .renderDiagram(code)
          .then((response) => {
            if (this.destroyed || this.cache.get(code) !== entry) return;
            const result: DiagramResult = response.ok
              ? response.value
              : { ok: false, error: response.error.message };
            this.cacheSize -= entry.size;
            entry.result = result;
            entry.size = code.length + JSON.stringify(result).length;
            this.cacheSize += entry.size;
            this.evict();
            this.schedule();
          })
          .catch(() => {
            if (this.destroyed || this.cache.get(code) !== entry) return;
            entry.result = { ok: false, error: tr('图表服务不可用，请重新编辑后重试') };
            this.schedule();
          });
        this.evict();
        return entry;
      }
      private evict(): void {
        while (this.cache.size > 64 || this.cacheSize > 8_000_000) {
          const first = this.cache.entries().next().value;
          if (!first) break;
          this.cache.delete(first[0]);
          this.cacheSize -= first[1].size;
        }
      }
      private scan(): void {
        if (this.destroyed) return;
        const state = this.view.state.field(diagramState);
        for (const [element, binding] of this.bindings)
          if (!this.valid(element, binding)) this.bindings.delete(element);
        if (!state.enabled) return;
        for (const range of this.view.visibleRanges)
          state.index.ranges.between(range.from, range.to, (_from, _to, value) => {
            this.request(value.code);
          });
        for (const selected of this.view.state.selection.ranges) {
          const expression = state.index.expressionAt(selected.head);
          if (expression) this.request(expression.code);
        }
        for (const element of this.view.contentDOM.querySelectorAll<HTMLElement>('.cm-diagram')) {
          const expression = this.source(element);
          if (!expression) continue;
          let binding = this.bindings.get(element);
          if (
            !binding ||
            binding.code !== expression.code ||
            binding.identity !== expression.identity
          ) {
            binding = {
              identity: expression.identity,
              code: expression.code,
              document: state.documentIdentity,
              applied: false,
            };
            this.bindings.set(element, binding);
          }
          if (!binding.applied) this.request(binding.code);
        }
        if (
          !frozen(this.view) &&
          [...this.bindings].some(
            ([element, binding]) =>
              !binding.applied &&
              this.valid(element, binding) &&
              this.cache.get(binding.code)?.result,
          )
        )
          this.view.dispatch({ effects: diagramLayoutChanged.of(undefined) });
      }
      private apply(): void {
        for (const [element, binding] of this.bindings) {
          const result = this.cache.get(binding.code)?.result;
          if (binding.applied || !result || !this.valid(element, binding)) continue;
          const content = element.querySelector<HTMLElement>('.cm-diagram-content'),
            status = element.querySelector<HTMLElement>('.cm-diagram-status');
          if (!content || !status) continue;
          if (result.ok) {
            content.replaceChildren(
              diagramDOM(
                element.ownerDocument,
                result.svg,
                this.view.state.facet(EditorView.cspNonce),
              ),
            );
            element.dataset.diagramStatus = 'ready';
            status.textContent = tr('双击或按 Enter 编辑图表源码');
            element.dataset.diagramCold = String(result.cold);
            element.dataset.diagramDuration = String(result.durationMs);
          } else {
            content.textContent = binding.code;
            element.dataset.diagramStatus = 'error';
            status.textContent = tr('图表错误：') + tr(result.error) + tr('；双击编辑源码');
          }
          binding.applied = true;
          this.view.requestMeasure();
        }
      }
      destroy(): void {
        this.destroyed = true;
        clearTimeout(this.timer);
        this.bindings.clear();
        this.cache.clear();
      }
    },
  );
}
