import { tr } from '../../../shared/i18n';
import { EditorSelection, type SelectionRange } from '@codemirror/state';
import { EditorView, WidgetType, runScopeHandlers } from '@codemirror/view';
import type { BlockWidgetDecision, PreviewRun } from './types';
import { toggleTaskTransaction } from '../task-markers';
import { linkTitle } from '../link-navigation';
import { bindFootnoteReference, bindFootnoteReturn } from '../footnote-navigation';
import { bindDirectoryButton } from '../heading-navigation';
import { calloutLabels } from '../../../shared/markdown/callouts';
import { mathPlaceholder } from '../math/dom';
import { diagramPlaceholder } from '../diagram/dom';
import { imagePlaceholder } from '../images/dom';

interface RunContext {
  view: EditorView;
  wrapper: HTMLElement;
  decision: BlockWidgetDecision;
  blocked: (view: EditorView) => boolean;
}

const widgetDecisions = new WeakMap<HTMLElement, BlockWidgetDecision>();

function blockAtEvent(view: EditorView, event: MouseEvent) {
  const target = event.target instanceof Element ? event.target : null;
  const wrapper = target?.closest<HTMLElement>('.cm-md-block');
  const decision = wrapper && widgetDecisions.get(wrapper);
  return wrapper && decision && view.contentDOM.contains(wrapper) ? { wrapper, decision } : null;
}

function selectionUnit(view: EditorView, position: number, detail: number): SelectionRange {
  if (detail === 2) return view.state.wordAt(position) ?? EditorSelection.cursor(position);
  if (detail >= 3) {
    const line = view.state.doc.lineAt(position);
    return EditorSelection.range(line.from, Math.min(view.state.doc.length, line.to + 1));
  }
  return EditorSelection.cursor(position);
}

/** Let CM own the mouse gesture while its first point comes from rendered text. */
export const blockPointerSelection = EditorView.mouseSelectionStyle.of((view, event) => {
  if (event.button !== 0 || view.composing || view.compositionStarted) return null;
  if (
    event.target instanceof Element &&
    event.target.closest(
      '.cm-md-task-checkbox, .cm-md-footnote-reference, .cm-md-footnote-return, .cm-md-toc-link',
    )
  )
    return null;
  const block = blockAtEvent(view, event);
  if (!block) return null;
  if (block.decision.diagram) return null;
  let initialSelection = view.state.selection;
  let start = selectionUnit(
    view,
    sourcePosition(view, block.wrapper, block.decision, event),
    event.detail,
  );
  return {
    get(current, extend, multiple) {
      const currentBlock = current === event ? block : blockAtEvent(view, current);
      const position =
        current === event
          ? start.head
          : currentBlock
            ? sourcePosition(view, currentBlock.wrapper, currentBlock.decision, current)
            : (view.posAtCoords({ x: current.clientX, y: current.clientY }, false) ?? start.head);
      const unit = current === event ? start : selectionUnit(view, position, event.detail);
      const range = extend
        ? initialSelection.main.extend(unit.from, unit.to)
        : EditorSelection.range(
            unit.from < start.from ? start.to : start.from,
            unit.from < start.from ? unit.from : unit.to,
          );
      return multiple
        ? initialSelection.addRange(range)
        : extend
          ? initialSelection.replaceRange(range)
          : EditorSelection.create([range]);
    },
    update(update) {
      if (!update.docChanged) return;
      initialSelection = initialSelection.map(update.changes);
      start = start.map(update.changes);
    },
  };
});

function liveBase(view: EditorView, wrapper: HTMLElement, fallback: number): number {
  try {
    return view.posAtDOM(wrapper, 0);
  } catch {
    return Math.min(view.state.doc.length, fallback);
  }
}

function sourcePosition(
  view: EditorView,
  wrapper: HTMLElement,
  decision: BlockWidgetDecision,
  event?: MouseEvent,
): number {
  let relative =
    (decision.table?.rows[0]?.cells[0]?.from ?? decision.lines[0]?.runs[0]?.from ?? decision.from) -
    decision.from;
  if (event) {
    const document = wrapper.ownerDocument;
    const point = document.caretPositionFromPoint?.(event.clientX, event.clientY);
    const node = point?.offsetNode;
    const element = node instanceof Element ? node : node?.parentElement;
    const span = element?.closest<HTMLElement>('[data-source-relative-from]');
    if (point && span && wrapper.contains(span)) {
      const range = document.createRange();
      range.setStart(span, 0);
      try {
        range.setEnd(point.offsetNode, point.offset);
        const start = Number(span.dataset.sourceRelativeFrom);
        const end = Number(span.dataset.sourceRelativeTo);
        relative =
          span.dataset.sourceAtomic === 'true'
            ? range.toString().length >= (span.textContent?.length ?? 0) / 2
              ? end
              : start
            : start + Math.min(range.toString().length, end - start);
      } catch {
        relative = Number(span.dataset.sourceRelativeFrom);
      }
    } else {
      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('[data-source-relative-from]')
          : null;
      if (target && wrapper.contains(target)) relative = Number(target.dataset.sourceRelativeFrom);
    }
  }
  let position = Math.max(
    0,
    Math.min(view.state.doc.length, liveBase(view, wrapper, decision.from) + relative),
  );
  if (position > 0 && position < view.state.doc.length) {
    const pair = view.state.doc.sliceString(position - 1, position + 1);
    if (/^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(pair)) position -= 1;
  }
  return position;
}

function appendRun(parent: HTMLElement, run: PreviewRun, context: RunContext): void {
  const { view, wrapper, decision, blocked } = context,
    base = decision.from;
  const span = parent.ownerDocument.createElement('span');
  span.textContent = run.text;
  span.className = run.styles.map((style) => `cm-md-${style}`).join(' ');
  span.dataset.sourceRelativeFrom = String(run.from - base);
  span.dataset.sourceRelativeTo = String(run.to - base);
  if (run.atomic) span.dataset.sourceAtomic = 'true';
  if (run.math !== undefined) {
    span.textContent = '';
    span.append(mathPlaceholder(span.ownerDocument, run.math, false, run.from - base));
  }
  if (run.image) {
    span.textContent = '';
    span.append(
      imagePlaceholder(view, run.image.source, run.text, run.image.title, run.image.width),
    );
  }
  if (run.footnote !== undefined) {
    span.classList.add('cm-md-inline-footnote');
    const button = parent.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'cm-md-footnote-reference';
    button.textContent = run.text;
    button.dataset.footnoteLabel = run.footnote;
    button.setAttribute('aria-label', tr('脚注 {0}，转到定义', run.text));
    button.title = tr('转到脚注定义；方向键可编辑引用源码，Alt+← 返回');
    bindFootnoteReference(
      button,
      view,
      () => liveBase(view, wrapper, base) + run.from - base + 2,
      blocked,
    );
    span.replaceChildren(button);
  }
  if (run.href !== undefined) {
    span.dataset.previewHref = run.href;
    span.title = linkTitle(run);
  }
  if (run.reference !== undefined) span.dataset.referenceLabel = run.reference;
  parent.append(span);
}

function appendTable(context: RunContext): void {
  const { wrapper, decision } = context;
  const preview = decision.table!;
  const document = wrapper.ownerDocument;
  const layout = document.createElement('div');
  layout.className = 'cm-md-table-layout';
  layout.style.paddingInlineStart = `${Math.max(0, preview.depth - preview.quoteDepth - preview.markers.length) * 1.4}em`;
  if (preview.quoteDepth) {
    layout.classList.add('cm-md-table-quoted');
    layout.style.setProperty('--quote-depth', String(preview.quoteDepth));
  }
  for (const text of preview.markers) {
    const marker = document.createElement('span');
    marker.className = 'cm-md-marker';
    marker.textContent = /^[-+*]$/.test(text) ? '•' : text;
    marker.setAttribute('aria-hidden', 'true');
    layout.append(marker);
  }
  const scroll = document.createElement('div');
  scroll.className = 'cm-md-table-scroll';
  const table = document.createElement('table');
  table.className = 'cm-md-table';
  let body: HTMLTableSectionElement | undefined;
  for (let index = 0; index < preview.rows.length; index++) {
    const data = preview.rows[index]!;
    let section: HTMLTableSectionElement;
    if (data.header) section = table.createTHead();
    else section = body ??= table.createTBody();
    const row = section.insertRow();
    for (const cell of data.cells) {
      const element = document.createElement(data.header ? 'th' : 'td');
      if (data.header) element.setAttribute('scope', 'col');
      const alignment = preview.alignments[cell.column];
      if (alignment) element.style.textAlign = alignment;
      element.dataset.sourceRelativeFrom = String(cell.from - decision.from);
      element.dataset.sourceRelativeTo = String(cell.to - decision.from);
      element.dataset.tableRow = String(index);
      element.dataset.tableColumn = String(cell.column);
      if (cell.missing) element.title = tr('源码省略的空单元格；点击定位行尾，Tab 可补齐');
      for (const run of cell.runs) appendRun(element, run, context);
      if (!cell.runs.length) element.append(document.createElement('br'));
      row.append(element);
    }
  }
  scroll.append(table);
  layout.append(scroll);
  wrapper.append(layout);
}

class MarkdownBlockWidget extends WidgetType {
  constructor(
    readonly decision: BlockWidgetDecision,
    readonly blocked: (view: EditorView) => boolean,
  ) {
    super();
  }

  override eq(other: WidgetType): boolean {
    return other instanceof MarkdownBlockWidget && this.decision.key === other.decision.key;
  }

  override get estimatedHeight(): number {
    if (this.decision.callout?.gap) return 12;
    if (this.decision.callout?.header) return Math.max(0, this.decision.lines.length) * 30 + 30;
    if (this.decision.metadata) return 60 + Math.max(1, this.decision.metadata.entries.length) * 28;
    if (this.decision.directory)
      return 48 + Math.max(1, this.decision.directory.entries.length) * 30;
    if (this.decision.kind === 'heading') return this.decision.level === 1 ? 54 : 42;
    if (this.decision.kind === 'hr') return 29;
    if (this.decision.diagram) return 180;
    if (this.decision.table) return Math.max(1, this.decision.table.rows.length) * 37;
    if (this.decision.footnote)
      return (
        Math.max(1, this.decision.lines.length) * 30 + (this.decision.footnote.header ? 26 : 0)
      );
    return Math.max(1, this.decision.lines.length) * 30;
  }

  override toDOM(view: EditorView): HTMLElement {
    const decision = this.decision;
    const document = view.dom.ownerDocument;
    const wrapper = document.createElement('div');
    widgetDecisions.set(wrapper, decision);
    wrapper.className = `cm-md-block cm-md-block-${decision.kind}`;
    if (decision.callout) {
      wrapper.classList.add('cm-md-callout');
      wrapper.dataset.calloutType = decision.callout.type;
      if (decision.callout.gap) wrapper.classList.add('cm-md-callout-gap');
    }
    wrapper.dataset.livePreviewKind = decision.kind;
    wrapper.contentEditable = 'false';
    wrapper.tabIndex = 0;
    wrapper.setAttribute('role', 'group');
    wrapper.setAttribute(
      'aria-label',
      tr(
        '{0}，按 Enter 编辑源码',
        tr(
          {
            heading: '标题',
            quote: '引用',
            'list-item': '列表项',
            hr: '分隔线',
            table: '表格',
            footnote: '脚注定义',
            metadata: 'YAML 元数据',
            toc: '目录',
            math: '数学公式',
            diagram: 'Mermaid 图表',
          }[decision.kind],
        ),
      ),
    );
    const context: RunContext = { view, wrapper, decision, blocked: this.blocked };
    if (decision.callout?.header) {
      const label = calloutLabels[decision.callout.type];
      const caption = document.createElement('div');
      caption.className = 'cm-md-callout-title';
      caption.dataset.sourceRelativeFrom = '0';
      caption.dataset.sourceRelativeTo = '0';
      caption.dataset.sourceAtomic = 'true';
      const icon = document.createElement('span');
      icon.className = 'cm-md-callout-icon';
      icon.textContent = label.icon;
      icon.setAttribute('aria-hidden', 'true');
      const title = document.createElement('span');
      title.textContent = label.text;
      caption.append(icon, title);
      wrapper.append(caption);
      wrapper.setAttribute('aria-label', tr('{0} 提示，按 Enter 编辑当前段落源码', label.text));
    }
    if (decision.footnote?.header) {
      const note = decision.footnote,
        caption = document.createElement('div');
      caption.className = 'cm-md-footnote-caption';
      caption.dataset.footnoteLabel = note.label;
      const label = document.createElement('span');
      label.textContent = tr('脚注 {0}', note.number ?? note.sourceLabel);
      caption.append(label);
      if (note.references) {
        for (let index = -1; index < note.references; index++) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'cm-md-footnote-return';
          button.textContent = index < 0 ? '↩' : String(index + 1);
          button.setAttribute(
            'aria-label',
            index < 0
              ? tr('返回脚注 {0} 的上次引用', note.number ?? note.sourceLabel)
              : tr('返回脚注 {0} 的引用 {1}', note.number ?? note.sourceLabel, index + 1),
          );
          button.title =
            index < 0 ? tr('返回上次引用 (Alt+←)') : tr('返回第 {0} 处引用', index + 1);
          if (index >= 0) button.dataset.footnoteOccurrence = String(index);
          bindFootnoteReturn(button, view, note.label, index < 0 ? undefined : index, this.blocked);
          caption.append(button);
        }
      }
      wrapper.append(caption);
    }
    if (decision.diagram) {
      wrapper.append(diagramPlaceholder(document, decision.diagram.code, decision.diagram.offset));
    } else if (decision.math) {
      wrapper.append(mathPlaceholder(document, decision.math.tex, true, decision.math.offset));
    } else if (decision.metadata) {
      const metadata = decision.metadata;
      const title = document.createElement('div');
      title.className = 'cm-md-card-title';
      title.textContent = tr('YAML 元数据');
      wrapper.append(title);
      const fields = document.createElement('dl');
      for (const entry of metadata.entries) {
        const key = document.createElement('dt'),
          value = document.createElement('dd');
        key.textContent = entry.key;
        value.textContent = entry.value;
        fields.append(key, value);
      }
      wrapper.append(fields);
      const status = document.createElement('div');
      status.className = 'cm-md-card-status';
      status.textContent = metadata.errors.length
        ? tr('YAML 错误：{0}', metadata.errors[0])
        : metadata.warnings.length
          ? tr('YAML 提示：{0}', metadata.warnings[0])
          : metadata.count > metadata.entries.length
            ? tr('另有 {0} 个字段，进入源码查看', metadata.count - metadata.entries.length)
            : metadata.count
              ? tr('进入卡片编辑源码')
              : tr('空元数据，进入卡片编辑源码');
      wrapper.append(status);
    } else if (decision.directory) {
      const title = document.createElement('div');
      title.className = 'cm-md-card-title';
      title.textContent = tr('目录');
      wrapper.append(title);
      const navigation = document.createElement('nav');
      navigation.setAttribute('aria-label', tr('文档目录'));
      for (const entry of decision.directory.entries) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'cm-md-toc-link';
        button.textContent = entry.text || tr('无标题');
        button.dataset.headingAnchor = entry.anchor;
        button.style.paddingInlineStart = `${(entry.level - 1) * 18 + 4}px`;
        button.title = '#' + entry.anchor;
        bindDirectoryButton(button, view, entry.anchor, this.blocked);
        navigation.append(button);
      }
      wrapper.append(navigation);
      if (!decision.directory.complete || !decision.directory.entries.length) {
        const status = document.createElement('div');
        status.className = 'cm-md-card-status';
        status.textContent = !decision.directory.complete ? tr('目录更新中…') : tr('暂无标题');
        wrapper.append(status);
      }
    } else if (decision.kind === 'table') appendTable(context);
    else if (decision.kind === 'hr') wrapper.append(document.createElement('hr'));
    else {
      const content =
        decision.kind === 'heading'
          ? document.createElement(`h${Math.max(1, Math.min(6, decision.level ?? 1))}`)
          : decision.kind === 'quote'
            ? document.createElement('blockquote')
            : document.createElement('div');
      if (decision.kind === 'list-item') content.setAttribute('role', 'list');
      for (const line of decision.lines) {
        if (
          decision.footnote?.header &&
          line === decision.lines[0] &&
          !line.runs.some((run) => /\S/.test(run.text))
        )
          continue;
        const row = document.createElement(decision.kind === 'heading' ? 'span' : 'div');
        row.className = 'cm-md-block-line';
        row.style.paddingInlineStart = `${Math.max(0, line.depth - 1) * 1.4}em`;
        if ((line.quoteDepth ?? 0) > (decision.kind === 'quote' ? 1 : 0)) {
          row.classList.add('cm-md-nested-quote');
        }
        if (line.marker || line.task) row.setAttribute('role', 'listitem');
        if (line.marker && (!line.task || !/^[-+*]$/.test(line.marker))) {
          row.setAttribute('role', 'listitem');
          const marker = document.createElement('span');
          marker.className = 'cm-md-marker';
          marker.textContent =
            line.displayMarker ?? (/^[-+*]$/.test(line.marker) ? '•' : line.marker);
          marker.setAttribute('aria-hidden', 'true');
          row.append(marker);
        }
        if (line.task) {
          const task = line.task;
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'cm-md-task-checkbox';
          button.setAttribute('role', 'checkbox');
          button.setAttribute('aria-checked', String(task.checked));
          button.setAttribute(
            'aria-label',
            tr(
              '任务：{0}',
              line.runs
                .map((run) => run.text)
                .join('')
                .trim()
                .slice(0, 120) || '空任务',
            ),
          );
          button.title = tr('点击或按空格切换任务状态');
          button.textContent = task.checked ? '✓' : '';
          button.dataset.taskRelativeFrom = String(task.from - decision.from);
          button.disabled = view.state.readOnly || !view.state.facet(EditorView.editable);
          button.addEventListener('mousedown', (event) => {
            event.preventDefault();
            event.stopPropagation();
          });
          button.addEventListener('keydown', (event) => {
            if (event.key === ' ' || event.key === 'Enter') {
              event.stopPropagation();
              return;
            }
            if (
              !(event.ctrlKey || event.metaKey) ||
              event.altKey ||
              !['z', 'y'].includes(event.key.toLowerCase()) ||
              view.composing ||
              view.compositionStarted ||
              this.blocked(view) ||
              view.state.readOnly ||
              !view.state.facet(EditorView.editable)
            )
              return;
            const from = liveBase(view, wrapper, decision.from) + task.from - decision.from;
            if (!runScopeHandlers(view, event, 'editor')) return;
            event.preventDefault();
            event.stopPropagation();
            for (const candidate of view.contentDOM.querySelectorAll<HTMLButtonElement>(
              '.cm-md-task-checkbox',
            )) {
              const block = candidate.closest<HTMLElement>('.cm-md-block');
              if (
                block &&
                liveBase(view, block, 0) + Number(candidate.dataset.taskRelativeFrom) === from
              ) {
                candidate.focus({ preventScroll: true });
                return;
              }
            }
            view.focus();
          });
          button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (
              !wrapper.isConnected ||
              !view.contentDOM.contains(wrapper) ||
              view.composing ||
              view.compositionStarted ||
              this.blocked(view) ||
              view.state.readOnly ||
              !view.state.facet(EditorView.editable)
            )
              return;
            const from = liveBase(view, wrapper, decision.from) + task.from - decision.from;
            const spec = toggleTaskTransaction(view.state, from, task.checked);
            if (!spec) return;
            const keyboardFocus = document.activeElement === button;
            view.dispatch(spec);
            if (keyboardFocus)
              for (const candidate of view.contentDOM.querySelectorAll<HTMLButtonElement>(
                '.cm-md-task-checkbox',
              )) {
                const block = candidate.closest<HTMLElement>('.cm-md-block');
                if (
                  block &&
                  liveBase(view, block, 0) + Number(candidate.dataset.taskRelativeFrom) === from
                ) {
                  candidate.focus({ preventScroll: true });
                  break;
                }
              }
          });
          row.append(button);
          if (task.checked) row.classList.add('cm-md-task-complete');
        }
        const text =
          line.kind === 'heading' && decision.kind !== 'heading'
            ? document.createElement(`h${Math.max(1, Math.min(6, line.headingLevel ?? 1))}`)
            : document.createElement('span');
        text.className = 'cm-md-block-text';
        if (line.kind === 'hr') row.append(document.createElement('hr'));
        else {
          for (const run of line.runs) appendRun(text, run, context);
          if (!line.runs.length) text.append(document.createElement('br'));
          row.append(text);
        }
        content.append(row);
      }
      wrapper.append(content);
    }
    const reveal = (event?: MouseEvent): void => {
      if (
        !wrapper.isConnected ||
        !view.contentDOM.contains(wrapper) ||
        view.composing ||
        view.compositionStarted ||
        this.blocked(view)
      )
        return;
      const position = decision.diagram
        ? Math.min(
            view.state.doc.length,
            liveBase(view, wrapper, decision.from) + decision.diagram.editOffset,
          )
        : sourcePosition(view, wrapper, decision, event);
      const selection = event?.shiftKey
        ? EditorSelection.range(view.state.selection.main.anchor, position)
        : EditorSelection.cursor(position);
      view.dispatch({ selection, scrollIntoView: false, userEvent: 'select.pointer' });
      view.focus();
    };
    wrapper.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      if (view.composing || view.compositionStarted || this.blocked(view)) {
        event.preventDefault();
        return;
      }
      if (decision.diagram) {
        event.preventDefault();
        wrapper.focus({ preventScroll: true });
      }
    });
    wrapper.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || view.composing || view.compositionStarted || this.blocked(view))
        return;
      event.preventDefault();
      reveal();
    });
    if (decision.diagram)
      wrapper.addEventListener('dblclick', (event) => {
        event.preventDefault();
        event.stopPropagation();
        reveal(event);
      });
    return wrapper;
  }

  override ignoreEvent(event: Event): boolean {
    if (this.decision.diagram) return true;
    if (
      event.target instanceof Element &&
      event.target.closest(
        '.cm-md-task-checkbox, .cm-md-footnote-reference, .cm-md-footnote-return, .cm-md-toc-link',
      )
    )
      return true;
    return event.type !== 'mousedown';
  }
}

export function createBlockWidget(
  decision: BlockWidgetDecision,
  blocked: (view: EditorView) => boolean = () => false,
): WidgetType {
  return new MarkdownBlockWidget(decision, blocked);
}
