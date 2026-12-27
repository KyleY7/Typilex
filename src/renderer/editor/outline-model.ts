import type { Text } from '@codemirror/state';
import { syntaxTreeAvailable } from '@codemirror/language';
import type { EditorView, ViewUpdate } from '@codemirror/view';
import type { OutlineHeading } from '../../shared/markdown/document-outline';
import { activeOutlineAnchor } from '../../shared/outline-tree';
import { outlineState } from './outline-state';
import { outlineSidebarState, revealHeading, setOutlineSidebar } from './heading-navigation';

export interface OutlineSnapshot {
  documentId: string | null;
  revision: number;
  headings: readonly OutlineHeading[];
  complete: boolean;
  activeAnchor: string | null;
  flat: boolean;
  collapsed: readonly string[];
}
interface Context {
  view: EditorView;
  documentId: string;
  revision: number;
}

/** Derived sidebar metadata only; never scans headings on the editor's input transaction. */
export class OutlineModel {
  private context: Context | null = null;
  private visible = false;
  private consumers = 0;
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly measureKey = {};
  private summaryDoc: Text | null = null;
  private flat = false;
  private readonly collapsed = new Map<string, Set<string>>();
  private snapshot: OutlineSnapshot = {
    documentId: null,
    revision: -1,
    headings: [],
    complete: true,
    activeAnchor: null,
    flat: false,
    collapsed: [],
  };
  constructor(private readonly blocked: (view: EditorView) => boolean) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getSnapshot = (): OutlineSnapshot => this.snapshot;
  private notify(): void {
    for (const listener of this.listeners) listener();
  }
  private setContext(context: Context | null): void {
    const changed =
      this.context?.view !== context?.view || this.context?.documentId !== context?.documentId;
    if (!changed && this.context && context) {
      this.context.revision = context.revision;
      return;
    }
    this.context = context;
    if (changed) {
      if (this.timer !== undefined) clearTimeout(this.timer);
      this.timer = undefined;
      this.summaryDoc = null;
      this.snapshot = {
        documentId: context?.documentId ?? null,
        revision: -1,
        headings: [],
        complete: !context,
        activeAnchor: null,
        flat: this.flat,
        collapsed: [...(this.collapsed.get(context?.documentId ?? '') ?? [])],
      };
      this.notify();
    }
  }
  attach(view: EditorView | null, documentId?: string, revision = 0): void {
    if (this.disposed) return;
    this.setContext(view && documentId ? { view, documentId, revision } : null);
    this.configureConsumer();
    this.schedule();
  }
  private configureConsumer(): void {
    const view = this.context?.view;
    if (view && view.state.field(outlineSidebarState) !== this.visible)
      view.dispatch({ effects: setOutlineSidebar.of(this.visible) });
  }
  observePanel(): () => void {
    this.consumers++;
    this.setVisible(true);
    return () => {
      if (--this.consumers === 0) this.setVisible(false);
    };
  }
  setVisible(visible: boolean): void {
    if (this.disposed || visible === this.visible) return;
    this.visible = visible;
    if (!visible && this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.configureConsumer();
    this.schedule();
  }
  observe(update: ViewUpdate, documentId: string, revision: number): void {
    if (this.disposed) return;
    if (this.context?.view === update.view && this.context.documentId === documentId)
      this.context.revision = revision;
    else this.setContext({ view: update.view, documentId, revision });
    if (!this.visible) return;
    if (
      update.docChanged ||
      update.state.field(outlineState) !== update.startState.field(outlineState)
    )
      this.schedule();
    if (update.viewportChanged || update.geometryChanged) this.measureActive();
  }
  private unavailable(view: EditorView): boolean {
    return view.composing || view.compositionStarted || this.blocked(view);
  }
  private schedule(): void {
    if (!this.visible || this.disposed || !this.context || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const context = this.context;
      if (!this.visible || this.disposed || !context) return;
      if (this.unavailable(context.view)) {
        this.schedule();
        return;
      }
      const state = context.view.state;
      this.summaryDoc = state.doc;
      this.snapshot = {
        documentId: context.documentId,
        revision: context.revision,
        headings: state.field(outlineState).index.headings.map((heading) => ({ ...heading })),
        complete: syntaxTreeAvailable(state, state.doc.length),
        activeAnchor: this.snapshot.activeAnchor,
        flat: this.flat,
        collapsed: [...(this.collapsed.get(context.documentId) ?? [])],
      };
      this.notify();
      this.measureActive();
    }, 120);
  }
  private measureActive(): void {
    const context = this.context;
    if (
      !this.visible ||
      !context ||
      this.summaryDoc !== context.view.state.doc ||
      this.snapshot.revision !== context.revision
    )
      return;
    const view = context.view,
      doc = this.summaryDoc;
    view.requestMeasure({
      key: this.measureKey,
      read: () => {
        if (this.context !== context || !this.visible || view.state.doc !== doc) return null;
        const height = Math.min(
          view.contentHeight,
          Math.max(0, view.scrollDOM.getBoundingClientRect().top - view.documentTop),
        );
        return activeOutlineAnchor(this.snapshot.headings, view.lineBlockAtHeight(height).from);
      },
      write: (anchor) => {
        if (
          this.context !== context ||
          !this.visible ||
          view.state.doc !== doc ||
          anchor === this.snapshot.activeAnchor
        )
          return;
        this.snapshot = { ...this.snapshot, activeAnchor: anchor };
        this.notify();
      },
    });
  }
  scrolled(): void {
    this.measureActive();
  }
  navigate(documentId: string, revision: number, anchor: string): boolean {
    const context = this.context;
    if (
      !this.visible ||
      !context ||
      context.documentId !== documentId ||
      context.revision !== revision ||
      this.snapshot.documentId !== documentId ||
      this.snapshot.revision !== revision ||
      this.summaryDoc !== context.view.state.doc ||
      this.unavailable(context.view)
    )
      return false;
    return revealHeading(context.view, '#' + encodeURIComponent(anchor));
  }
  setFlat(flat: boolean): void {
    if (this.disposed || flat === this.flat) return;
    this.flat = flat;
    this.snapshot = { ...this.snapshot, flat };
    this.notify();
  }
  toggleCollapsed(documentId: string, anchor: string): void {
    if (
      this.disposed ||
      documentId !== this.context?.documentId ||
      !this.snapshot.headings.some((heading) => heading.anchor === anchor)
    )
      return;
    const next = new Set(this.collapsed.get(documentId));
    if (next.has(anchor)) next.delete(anchor);
    else next.add(anchor);
    this.collapsed.set(documentId, next);
    this.snapshot = { ...this.snapshot, collapsed: [...next] };
    this.notify();
  }
  setAllCollapsed(documentId: string, collapse: boolean): void {
    if (this.disposed || documentId !== this.context?.documentId) return;
    const next = collapse
      ? this.snapshot.headings
          .filter((heading, index, all) => (all[index + 1]?.level ?? 0) > heading.level)
          .map((heading) => heading.anchor)
      : [];
    this.collapsed.set(documentId, new Set(next));
    this.snapshot = { ...this.snapshot, collapsed: next };
    this.notify();
  }
  release(documentId: string): void {
    this.collapsed.delete(documentId);
  }
  dispose(): void {
    this.disposed = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.context = null;
    this.summaryDoc = null;
    this.listeners.clear();
    this.collapsed.clear();
  }
}
