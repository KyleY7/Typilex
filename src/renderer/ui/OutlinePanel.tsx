import { tr } from '../../shared/i18n';
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import { outlineRows, activeOutlineIndex } from '../../shared/outline-tree';
import type { OutlineRow } from '../../shared/outline-tree';
import type { WorkspaceController } from '../editor/workspace';

const rowHeight = 30;
export const OutlinePanel = memo(function OutlinePanel({
  controller,
  documentId,
  revision,
  onNavigate,
}: {
  controller: WorkspaceController;
  documentId: string | null;
  revision: number;
  onNavigate?: () => void;
}): ReactNode {
  const model = controller.outline;
  const snapshot = useSyncExternalStore(model.subscribe, model.getSnapshot);
  const [selected, setSelected] = useState('');
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(400);
  const [notice, setNotice] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => model.observePanel(), [model]);
  useEffect(() => {
    const element = list.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const collapsed = useMemo(() => new Set(snapshot.collapsed), [snapshot.collapsed]);
  const rows = useMemo(
    () => outlineRows(snapshot.headings, collapsed, snapshot.flat),
    [snapshot.headings, collapsed, snapshot.flat],
  );
  const positions = useMemo(
    () => new Map(snapshot.headings.map((heading) => [heading.anchor, heading.from])),
    [snapshot.headings],
  );
  const activeIndex = activeOutlineIndex(rows, positions.get(snapshot.activeAnchor ?? '') ?? -1);
  const active = rows[activeIndex]?.anchor;
  const stale = snapshot.documentId !== documentId || snapshot.revision !== revision;
  const start = Math.max(
    0,
    Math.min(
      Math.max(0, rows.length - Math.ceil(height / rowHeight) - 12),
      Math.floor(scroll / rowHeight) - 6,
    ),
  );
  const end = Math.min(rows.length, start + Math.ceil(height / rowHeight) + 12);
  const visible = rows.slice(start, end);
  const id = (anchor: string) =>
    (onNavigate ? 'popup-' : '') + 'outline-' + documentId + '-' + encodeURIComponent(anchor);
  useEffect(() => {
    if (!rows.some((row) => row.anchor === selected)) setSelected(rows[0]?.anchor ?? '');
  }, [rows, selected]);
  // Reveal a new reading position without stealing focus or tracking manual tree scrolling.
  useLayoutEffect(() => {
    if (activeIndex < 0 || list.current === document.activeElement) return;
    revealRow(activeIndex);
    setSelected(active);
  }, [activeIndex, active]);
  function focus(index: number) {
    const bounded = Math.max(0, Math.min(rows.length - 1, index)),
      row = rows[bounded];
    if (!row) return;
    setSelected(row.anchor);
    revealRow(bounded);
  }
  function revealRow(bounded: number) {
    const element = list.current;
    if (element) {
      const top = bounded * rowHeight;
      if (top < element.scrollTop) element.scrollTop = top;
      else if (top + rowHeight > element.scrollTop + element.clientHeight)
        element.scrollTop = top + rowHeight - element.clientHeight;
      setScroll(element.scrollTop);
    }
  }
  function navigate(row: OutlineRow) {
    if (documentId && !stale && model.navigate(documentId, revision, row.anchor)) {
      setNotice(null);
      onNavigate?.();
    } else setNotice(tr('大纲正在更新或输入法尚未确认，请稍后跳转。'));
  }
  function toggle(row: OutlineRow) {
    if (documentId && !stale) model.toggleCollapsed(documentId, row.anchor);
  }
  return (
    <section className="outline-panel" aria-label={tr('大纲面板')}>
      <div className="outline-heading">
        <strong>{tr('大纲')}</strong>
        <span>{snapshot.headings.length}</span>
        <button
          type="button"
          aria-label={tr('扁平大纲')}
          title={tr('切换扁平大纲')}
          aria-pressed={snapshot.flat}
          onClick={() => model.setFlat(!snapshot.flat)}
        >
          {tr('扁平')}
        </button>
        <button
          type="button"
          aria-label={tr('折叠全部标题')}
          title={tr('折叠全部标题')}
          disabled={!documentId || stale || snapshot.flat}
          onClick={() => documentId && model.setAllCollapsed(documentId, true)}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path d="M4 2l4 4 4-4M4 14l4-4 4 4" />
          </svg>
        </button>
        <button
          type="button"
          aria-label={tr('展开全部标题')}
          title={tr('展开全部标题')}
          disabled={!documentId || stale || snapshot.flat}
          onClick={() => documentId && model.setAllCollapsed(documentId, false)}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path d="M4 6l4-4 4 4M4 10l4 4 4-4" />
          </svg>
        </button>
      </div>
      {(stale || !snapshot.complete) && (
        <p role="status" className="outline-status">
          {stale ? tr('正在更新大纲…') : tr('正在解析后续标题…')}
        </p>
      )}
      {notice && (
        <p role="status" className="outline-status">
          {notice}
        </p>
      )}
      <div
        ref={list}
        role="tree"
        aria-label={tr('文档大纲')}
        tabIndex={0}
        className="outline-tree"
        aria-busy={stale || !snapshot.complete}
        aria-activedescendant={
          visible.some((row) => row.anchor === selected) ? id(selected) : undefined
        }
        onScroll={(event) => setScroll(event.currentTarget.scrollTop)}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            stale
          )
            return;
          if (
            ![
              'ArrowDown',
              'ArrowUp',
              'Home',
              'End',
              'ArrowRight',
              'ArrowLeft',
              'Enter',
              ' ',
            ].includes(event.key)
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          const index = rows.findIndex((row) => row.anchor === selected),
            row = rows[index];
          if (event.key === 'ArrowDown') focus(index + 1);
          else if (event.key === 'ArrowUp') focus(index - 1);
          else if (event.key === 'Home') focus(0);
          else if (event.key === 'End') focus(rows.length - 1);
          else if (row && (event.key === 'Enter' || event.key === ' ')) navigate(row);
          else if (row && event.key === 'ArrowRight' && row.hasChildren) {
            if (collapsed.has(row.anchor)) toggle(row);
            else if (rows[index + 1]?.depth > row.depth) focus(index + 1);
          } else if (row && event.key === 'ArrowLeft' && !snapshot.flat) {
            if (row.hasChildren && !collapsed.has(row.anchor)) toggle(row);
            else {
              const parent = rows.findIndex((candidate) => candidate.anchor === row.parentAnchor);
              if (parent >= 0) focus(parent);
            }
          }
        }}
      >
        <div role="presentation" style={{ height: start * rowHeight }} />
        {visible.map((row) => (
          <div
            role="treeitem"
            key={row.anchor}
            id={id(row.anchor)}
            aria-label={row.text || tr('空标题')}
            data-anchor={row.anchor}
            aria-level={row.depth + 1}
            aria-selected={selected === row.anchor}
            aria-current={active === row.anchor ? 'location' : undefined}
            aria-expanded={row.hasChildren ? !collapsed.has(row.anchor) : undefined}
            aria-disabled={stale}
            className="outline-row"
            style={{ height: rowHeight, paddingLeft: 8 + row.depth * 14 }}
          >
            {row.hasChildren ? (
              <button
                type="button"
                tabIndex={-1}
                disabled={stale}
                className="outline-fold"
                aria-label={`${collapsed.has(row.anchor) ? tr('展开') : tr('折叠')} ${row.text}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => toggle(row)}
              >
                {collapsed.has(row.anchor) ? '›' : '⌄'}
              </button>
            ) : (
              <span className="outline-fold" aria-hidden="true">
                ·
              </span>
            )}
            <button
              type="button"
              tabIndex={-1}
              disabled={stale}
              className="outline-title"
              aria-label={tr('跳转到 ') + (row.text || tr('空标题'))}
              title={row.text}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setSelected(row.anchor);
                navigate(row);
              }}
            >
              {row.text || tr('空标题')}
            </button>
          </div>
        ))}
        <div role="presentation" style={{ height: Math.max(0, rows.length - end) * rowHeight }} />
        {!rows.length && !stale && (
          <p className="sidebar-empty">
            {documentId
              ? snapshot.complete
                ? tr('未发现标题。')
                : tr('正在读取标题…')
              : tr('打开文档后显示标题。')}
          </p>
        )}
      </div>
    </section>
  );
});
