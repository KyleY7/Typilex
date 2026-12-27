import { tr } from '../../shared/i18n';
import { Prec, type EditorState, type Extension } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { EditorView, ViewPlugin, keymap, type ViewUpdate } from '@codemirror/view';
import { tableCellAt, tableNodeAt, tableSource } from './tables';
import { tableCommand, preserveTableSelections, type TableAction } from './table-commands';

const controls: Array<{ action: TableAction | 'copy'; label: string; icon: string }> = [
  { action: 'row-above', label: '上方插入行', icon: '↑行' },
  { action: 'row-below', label: '下方插入行', icon: '↓行' },
  { action: 'row-delete', label: '删除数据行', icon: '−行' },
  { action: 'row-up', label: '上移行', icon: '⇡' },
  { action: 'row-down', label: '下移行', icon: '⇣' },
  { action: 'column-left', label: '左侧插入列', icon: '←列' },
  { action: 'column-right', label: '右侧插入列', icon: '列→' },
  { action: 'column-delete', label: '删除列', icon: '−列' },
  { action: 'column-previous', label: '左移列', icon: '⇠' },
  { action: 'column-next', label: '右移列', icon: '⇢' },
  { action: 'align-left', label: '列左对齐', icon: '左' },
  { action: 'align-center', label: '列居中', icon: '中' },
  { action: 'align-right', label: '列右对齐', icon: '右' },
  { action: 'copy', label: '复制表格 Markdown', icon: '复制' },
  { action: 'table-delete', label: '删除表格', icon: '删表' },
];
interface Hover {
  position: number;
  row: number;
  column: number;
  element: HTMLElement;
}

export function tableTools(composing: (state: EditorState) => boolean): Extension {
  class Tools {
    readonly dom: HTMLDivElement;
    private readonly message: HTMLSpanElement;
    private hover: Hover | null = null;
    private hoverTimer: ReturnType<typeof setTimeout> | undefined;
    private destroyed = false;
    private buttons: Array<{ action: TableAction | 'copy'; element: HTMLButtonElement }> = [];

    constructor(readonly view: EditorView) {
      const document = view.dom.ownerDocument;
      this.dom = document.createElement('div');
      this.dom.className = 'cm-table-tools';
      this.dom.setAttribute('role', 'toolbar');
      this.dom.setAttribute('aria-label', tr('表格工具'));
      this.dom.hidden = true;
      for (const control of controls) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = tr(control.icon);
        button.setAttribute('aria-label', tr(control.label));
        button.title = tr(control.label);
        button.addEventListener('mousedown', (event) => event.preventDefault());
        button.addEventListener('click', () => {
          void this.execute(control.action);
        });
        this.buttons.push({ action: control.action, element: button });
        this.dom.append(button);
      }
      this.message = document.createElement('span');
      this.message.setAttribute('role', 'status');
      this.dom.append(this.message);
      this.dom.addEventListener('mouseenter', this.refreshControls);
      view.dom.append(this.dom);
      view.dom.addEventListener('mousemove', this.onMove);
      view.dom.addEventListener('mouseleave', this.onLeave);
      view.dom.addEventListener('focusout', this.onBlur);
      view.scrollDOM.addEventListener('scroll', this.onScroll);
      this.sync();
    }

    private onMove = (event: MouseEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      if (target && this.dom.contains(target)) {
        clearTimeout(this.hoverTimer);
        this.hoverTimer = undefined;
        return;
      }
      const cell = target?.closest<HTMLElement>('[data-table-row][data-table-column]');
      const wrapper = cell?.closest<HTMLElement>('.cm-md-block-table');
      if (cell && wrapper && this.view.contentDOM.contains(wrapper)) {
        clearTimeout(this.hoverTimer);
        this.hoverTimer = undefined;
        const previous = this.hover;
        this.hover = {
          position: this.view.posAtDOM(wrapper, 0),
          row: Number(cell.dataset.tableRow),
          column: Number(cell.dataset.tableColumn),
          element: wrapper,
        };
        if (
          previous?.element !== wrapper ||
          previous.row !== this.hover.row ||
          previous.column !== this.hover.column
        )
          this.refreshControls();
      } else if (this.hover && !this.hoverTimer)
        this.hoverTimer = setTimeout(() => {
          this.hoverTimer = undefined;
          this.hover = null;
          if (!this.destroyed) this.sync();
        }, 200);
      this.sync();
    };
    private onLeave = (): void => {
      clearTimeout(this.hoverTimer);
      this.hoverTimer = undefined;
      this.hover = null;
      this.sync();
    };
    private onScroll = (): void => {
      this.sync();
    };
    private onBlur = (): void => {
      queueMicrotask(() => {
        if (!this.destroyed) this.sync();
      });
    };

    private context() {
      if (
        this.destroyed ||
        this.view.composing ||
        this.view.compositionStarted ||
        composing(this.view.state)
      )
        return null;
      if (this.hover && !this.hover.element.isConnected) {
        for (const element of this.view.contentDOM.querySelectorAll<HTMLElement>(
          '.cm-md-block-table',
        ))
          if (this.view.posAtDOM(element, 0) === this.hover.position) {
            this.hover.element = element;
            break;
          }
      }
      const hover = this.hover?.element.isConnected ? this.hover : null;
      if (
        !hover &&
        !this.view.hasFocus &&
        !this.dom.contains(this.view.dom.ownerDocument.activeElement)
      )
        return null;
      const position = hover?.position ?? this.view.state.selection.main.head;
      const node = tableNodeAt(this.view.state.doc, syntaxTree(this.view.state), position);
      return node ? { node, position, hover } : null;
    }

    private modelContext() {
      const context = this.context();
      if (!context) return null;
      const model = tableSource(this.view.state.doc, context.node);
      if (!model) return null;
      const location = context.hover ?? tableCellAt(model, context.position);
      return {
        model,
        row: Math.max(0, Math.min(model.rows.length, location.row)),
        column: Math.max(0, Math.min(model.columns - 1, location.column)),
      };
    }

    private refreshControls = (): void => {
      const context = this.modelContext();
      if (!context) return;
      for (const { action, element } of this.buttons) {
        let allowed = action === 'copy' || !this.view.state.readOnly;
        if (action === 'row-delete') allowed &&= context.row > 0;
        if (action === 'row-up') allowed &&= context.row > 1;
        if (action === 'row-down')
          allowed &&= context.row > 0 && context.row < context.model.rows.length;
        if (action === 'column-delete') allowed &&= context.model.columns > 1;
        if (action === 'column-previous') allowed &&= context.column > 0;
        if (action === 'column-next') allowed &&= context.column < context.model.columns - 1;
        element.disabled = !allowed;
      }
    };

    private sync(): void {
      const context = this.context();
      this.dom.hidden = !context;
      if (!context) return;
      this.view.requestMeasure({
        key: this,
        read: () => {
          if (this.destroyed || this.dom.hidden) return null;
          const outer = this.view.dom.getBoundingClientRect();
          const viewport = this.view.scrollDOM.getBoundingClientRect();
          const target =
            context.hover?.element.getBoundingClientRect() ??
            this.view.coordsAtPos(context.position);
          if (!target) return null;
          const tools = this.dom.getBoundingClientRect();
          const minimum = viewport.top - outer.top + 4;
          let top = target.top - outer.top - tools.height - 6;
          if (top < minimum) top = target.bottom - outer.top + 6;
          return {
            left: Math.max(4, Math.min(target.left - outer.left, outer.width - tools.width - 4)),
            top: Math.max(minimum, Math.min(top, viewport.bottom - outer.top - tools.height - 4)),
          };
        },
        write: (position) => {
          if (!position || this.destroyed) return;
          this.dom.style.left = `${position.left}px`;
          this.dom.style.top = `${position.top}px`;
        },
      });
    }

    private async execute(action: TableAction | 'copy'): Promise<void> {
      const context = this.modelContext();
      if (!context) return;
      this.message.textContent = '';
      if (action === 'copy') {
        const text = this.view.state.doc.sliceString(context.model.from, context.model.to);
        try {
          const result = await window.desktop.writeClipboard(text);
          if (!result.ok) throw new Error(result.error.message);
          if (!this.destroyed) this.message.textContent = tr('已复制');
        } catch {
          if (!this.destroyed) this.message.textContent = tr('复制失败');
        }
        if (!this.destroyed) this.sync();
        return;
      }
      if (this.view.state.readOnly || !this.view.state.facet(EditorView.editable)) return;
      const spec = tableCommand(
        this.view.state.doc,
        context.model,
        action,
        context.row,
        context.column,
      );
      if (spec) {
        this.hover = null;
        this.view.dispatch(preserveTableSelections(this.view.state.selection, spec));
        this.view.focus();
      }
      this.refreshControls();
      this.sync();
    }

    focus(): boolean {
      this.sync();
      if (this.dom.hidden) return false;
      this.refreshControls();
      this.buttons.find((button) => !button.element.disabled)?.element.focus();
      return true;
    }
    update(update: ViewUpdate): void {
      if (update.docChanged) {
        this.hover = null;
        clearTimeout(this.hoverTimer);
        this.hoverTimer = undefined;
      }
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.geometryChanged ||
        update.focusChanged ||
        update.transactions.some((transaction) => transaction.effects.length)
      )
        this.sync();
    }
    destroy(): void {
      this.destroyed = true;
      clearTimeout(this.hoverTimer);
      this.view.dom.removeEventListener('mousemove', this.onMove);
      this.view.dom.removeEventListener('mouseleave', this.onLeave);
      this.view.dom.removeEventListener('focusout', this.onBlur);
      this.view.scrollDOM.removeEventListener('scroll', this.onScroll);
      this.dom.remove();
    }
  }
  const plugin = ViewPlugin.fromClass(Tools);
  return [
    plugin,
    Prec.highest(
      keymap.of([{ key: 'Alt-t', run: (view) => view.plugin(plugin)?.focus() ?? false }]),
    ),
  ];
}
