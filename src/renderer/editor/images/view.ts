import { tr } from '../../../shared/i18n';
import type { Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import type { ImageResource } from '../../../shared/image-contracts';
import type { Result } from '../../../shared/contracts';
import { imageDocumentState, imageLayoutChanged } from '../image-context';
import { captureLayoutAnchor } from '../layout-anchor';
import { observeImageMount } from './dom';

interface Binding {
  source: string;
  context: object;
  result?: Result<ImageResource>;
  image?: HTMLImageElement;
  applied: boolean;
}

/** Only rendered tiles load. Detached tiles and obsolete document paths cannot publish. */
export function imageRendering(blocked: (view: EditorView) => boolean): Extension {
  const frozen = (view: EditorView) => view.composing || view.compositionStarted || blocked(view);
  return ViewPlugin.fromClass(
    class {
      private bindings = new Map<HTMLElement, Binding>();
      private cache = new Map<string, { promise: Promise<Result<ImageResource>>; bytes: number }>();
      private queue: Array<() => void> = [];
      private active = 0;
      private bytes = 0;
      private timer?: ReturnType<typeof setTimeout>;
      private destroyed = false;
      private unobserve: () => void;
      constructor(readonly view: EditorView) {
        this.unobserve = observeImageMount(view, () => this.schedule());
        this.schedule();
      }
      update(update: ViewUpdate): void {
        if (
          update.state.field(imageDocumentState) !== update.startState.field(imageDocumentState)
        ) {
          this.bindings.clear();
          this.cache.clear();
          this.queue = [];
          this.bytes = 0;
          this.schedule();
        }
        if (
          update.transactions.some((t) => t.effects.some((e) => e.is(imageLayoutChanged))) &&
          !frozen(this.view)
        )
          this.apply();
        if (this.bindings.size || update.viewportChanged) this.schedule();
      }
      private valid(element: HTMLElement, binding: Binding): boolean {
        return (
          !this.destroyed &&
          element.isConnected &&
          this.view.contentDOM.contains(element) &&
          this.view.state.field(imageDocumentState) === binding.context &&
          this.bindings.get(element) === binding &&
          element.dataset.imageSource === binding.source
        );
      }
      private schedule(): void {
        if (this.destroyed || this.timer !== undefined) return;
        this.timer = setTimeout(() => {
          this.timer = undefined;
          this.scan();
        }, 0);
      }
      private request(source: string): Promise<Result<ImageResource>> {
        const context = this.view.state.field(imageDocumentState)!;
        const old = this.cache.get(source);
        if (old) return old.promise;
        const result = new Promise<Result<ImageResource>>((resolve) => {
          this.queue.push(() => {
            this.active++;
            const finish = (result: Result<ImageResource>) => {
              if (
                context === this.view.state.field(imageDocumentState) &&
                this.cache.get(source) === entry
              ) {
                entry.bytes = result.ok ? result.value.bytes : 0;
                this.bytes += entry.bytes;
                while (
                  (this.bytes > 32 * 1024 * 1024 || this.cache.size > 128) &&
                  this.cache.size > 1
                ) {
                  const key = this.cache.keys().next().value!;
                  const removed = this.cache.get(key)!;
                  this.cache.delete(key);
                  this.bytes -= removed.bytes;
                }
              }
              resolve(result);
              this.active--;
              this.pump();
            };
            void Promise.resolve()
              .then(() => window.desktop.loadImage({ id: context.id, source }))
              .then(finish, () =>
                finish({
                  ok: false,
                  error: { code: 'IMAGE_UNAVAILABLE', message: tr('图片加载失败。') },
                }),
              );
          });
          this.pump();
        });
        const entry = { promise: result, bytes: 0 };
        this.cache.set(source, entry);
        return result;
      }
      private pump(): void {
        while (!this.destroyed && this.active < 4 && this.queue.length) this.queue.shift()!();
      }
      private scan(): void {
        if (this.destroyed) return;
        for (const [element, binding] of this.bindings)
          if (!this.valid(element, binding)) this.bindings.delete(element);
        const context = this.view.state.field(imageDocumentState);
        if (!context) return;
        for (const element of this.view.contentDOM.querySelectorAll<HTMLElement>('.cm-image')) {
          if (this.bindings.has(element)) continue;
          const source = element.dataset.imageSource ?? '';
          const binding: Binding = { source, context, applied: false };
          this.bindings.set(element, binding);
          void this.request(source).then(async (result) => {
            if (!this.valid(element, binding)) return;
            if (result.ok) {
              const image = element.ownerDocument.createElement('img');
              image.alt = element.dataset.imageAlt ?? '';
              if (element.dataset.imageWidth)
                image.style.width = Number(element.dataset.imageWidth) + 'px';
              image.draggable = false;
              image.decoding = 'async';
              image.src = result.value.data;
              try {
                await image.decode();
              } catch {
                result = {
                  ok: false,
                  error: { code: 'IMAGE_DECODE', message: tr('无法解码此图片。') },
                };
              }
              if (result.ok) binding.image = image;
            }
            if (!this.valid(element, binding)) return;
            binding.result = result;
            this.schedule();
          });
        }
        if (
          !frozen(this.view) &&
          [...this.bindings.values()].some((binding) => binding.result && !binding.applied)
        )
          this.view.dispatch({
            effects: [...captureLayoutAnchor(this.view), imageLayoutChanged.of(undefined)],
          });
      }
      private apply(): void {
        for (const [element, binding] of this.bindings) {
          if (!binding.result || binding.applied || !this.valid(element, binding)) continue;
          if (binding.result.ok && binding.image) {
            element.replaceChildren(binding.image);
            element.dataset.imageStatus = 'ready';
          } else if (!binding.result.ok) {
            element.dataset.imageStatus = 'error';
            element.textContent = tr(
              '图片未加载{0}',
              element.dataset.imageAlt ? '：' + element.dataset.imageAlt : '',
            );
            element.title = tr('{0} · 进入此处修正源码', binding.result.error.message);
          }
          binding.applied = true;
        }
        this.view.requestMeasure();
      }
      destroy(): void {
        this.destroyed = true;
        this.unobserve();
        clearTimeout(this.timer);
        this.bindings.clear();
        this.cache.clear();
        this.queue = [];
      }
    },
  );
}
