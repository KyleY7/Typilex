import { tr } from '../../shared/i18n';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { FolderEntry, FolderFilter, FolderRoot } from '../../shared/folders';
import type { WorkspaceController } from '../editor/workspace';

const keyOf = (segments: readonly string[]) => JSON.stringify(segments);
const rowHeight = 30;
interface Row extends FolderEntry {
  key: string;
  level: number;
  position: number;
  siblings: number;
}

export const FileTree = memo(function FileTree({
  controller,
  root,
  version,
}: {
  controller: WorkspaceController;
  root: FolderRoot | null;
  version: number;
}): ReactNode {
  const [mode, setMode] = useState<FolderFilter['mode']>('normal');
  const [pattern, setPattern] = useState('**/*.md');
  const [appliedPattern, setAppliedPattern] = useState(pattern);
  const [cache, setCache] = useState(new Map<string, FolderEntry[]>());
  const [expanded, setExpanded] = useState(new Set<string>());
  const [loading, setLoading] = useState(new Set<string>());
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [selected, setSelected] = useState('');
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(400);
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const tree = useRef<HTMLDivElement>(null);
  const pendingNavigation = useRef({ index: 0, expand: false });
  const pendingFocus = useRef<number | null>(null);
  const typeahead = useRef({ text: '', time: 0 });
  const filter = useMemo<FolderFilter>(
    () => (mode === 'glob' ? { mode, pattern: appliedPattern } : { mode }),
    [mode, appliedPattern],
  );
  useEffect(() => {
    const timer = setTimeout(() => setAppliedPattern(pattern), 200);
    return () => clearTimeout(timer);
  }, [pattern]);
  const load = useCallback(
    async (segments: string[], version: number) => {
      if (!root) return;
      const key = keyOf(segments);
      setLoading((current) => new Set(current).add(key));
      try {
        const listing = await controller.readFolder({ rootId: root.id, segments, filter });
        if (version !== generation.current) return;
        if (!segments.length) {
          const { index, expand } = pendingNavigation.current;
          pendingNavigation.current = { index: 0, expand: false };
          const position =
            index < 0
              ? Math.max(0, listing.entries.length + index)
              : Math.min(index, listing.entries.length - 1);
          const next = listing.entries[position];
          if (next) {
            if (position > 0) pendingFocus.current = position;
            const selectedKey = keyOf(next.segments);
            setSelected(selectedKey);
            if (
              expand &&
              next.kind === 'directory' &&
              next.accessible &&
              tree.current === document.activeElement
            ) {
              setExpanded(new Set([selectedKey]));
              void load(next.segments, version);
            }
          }
        }
        setCache((current) => new Map(current).set(key, listing.entries));
        if (listing.truncated) setTruncated(true);
      } catch (failure) {
        if (version === generation.current)
          setError(failure instanceof Error ? failure.message : String(failure));
      } finally {
        if (version === generation.current)
          setLoading((current) => {
            const next = new Set(current);
            next.delete(key);
            return next;
          });
      }
    },
    [controller, root, filter],
  );
  useEffect(() => {
    const version = ++generation.current;
    pendingFocus.current = null;
    pendingNavigation.current = { index: 0, expand: false };
    setCache(new Map());
    setExpanded(new Set());
    setLoading(new Set());
    setError(null);
    setTruncated(false);
    setSelected('');
    setScroll(0);
    if (tree.current) tree.current.scrollTop = 0;
    void load([], version);
    return () => {
      generation.current++;
    };
  }, [load, refresh, version]);
  useEffect(() => {
    const element = tree.current;
    if (!element) return;
    const observe = new ResizeObserver(() => setHeight(element.clientHeight));
    observe.observe(element);
    return () => observe.disconnect();
  }, [root]);
  const rows = useMemo(() => {
    const result: Row[] = [];
    const visit = (segments: string[], level: number) => {
      const entries = cache.get(keyOf(segments)) ?? [];
      entries.forEach((entry, index) => {
        const key = keyOf(entry.segments);
        result.push({ ...entry, key, level, position: index + 1, siblings: entries.length });
        if (entry.kind === 'directory' && expanded.has(key)) visit(entry.segments, level + 1);
      });
    };
    visit([], 1);
    return result;
  }, [cache, expanded]);
  useEffect(() => {
    if (!rows.some((row) => row.key === selected)) setSelected(rows[0]?.key ?? '');
  }, [rows, selected]);
  useEffect(() => {
    const index = pendingFocus.current;
    if (index === null || !rows.length) return;
    pendingFocus.current = null;
    if (tree.current === document.activeElement) focus(index);
  }, [rows]);
  function focus(index: number) {
    const next = rows[Math.max(0, Math.min(rows.length - 1, index))];
    if (!next) return;
    setSelected(next.key);
    const element = tree.current;
    if (element) {
      const top = index * rowHeight;
      if (top < element.scrollTop) element.scrollTop = top;
      else if (top + rowHeight > element.scrollTop + element.clientHeight)
        element.scrollTop = top + rowHeight - element.clientHeight;
      setScroll(element.scrollTop);
    }
  }
  async function toggle(row: Row) {
    if (!row.accessible) {
      setError(tr('此项目不可访问，或链接形成循环、指向所选文件夹之外。'));
      return;
    }
    if (row.kind !== 'directory') return;
    if (expanded.has(row.key))
      setExpanded((current) => {
        const next = new Set(current);
        next.delete(row.key);
        return next;
      });
    else {
      setExpanded((current) => new Set(current).add(row.key));
      if (!cache.has(row.key) && !loading.has(row.key))
        await load(row.segments, generation.current);
    }
  }
  function open(row: Row) {
    if (!root) return;
    if (row.kind === 'directory' || !row.accessible) void toggle(row);
    else void controller.openFolderDocument({ rootId: root.id, segments: row.segments });
  }
  function action(segments: string[], command?: import('../../shared/path-actions').PathAction) {
    if (root) void controller.pathOperation({ entry: { rootId: root.id, segments } }, command);
  }
  const start = Math.max(0, Math.floor(scroll / rowHeight) - 6);
  const end = Math.min(rows.length, start + Math.ceil(height / rowHeight) + 12);
  const visible = rows.slice(start, end);
  const id = (key: string) => 'folder-' + root?.id + '-' + encodeURIComponent(key);
  return (
    <section className="file-browser" aria-label={tr('文件树面板')}>
      <div className="file-browser-heading">
        <strong
          onContextMenu={(event) => {
            if (root) {
              event.preventDefault();
              action([]);
            }
          }}
          title={root?.path}
        >
          {root?.name ?? tr('文件夹')}
        </strong>
        <button
          type="button"
          onClick={() => void controller.run('file.openFolder')}
          title={tr('打开文件夹')}
        >
          {tr('打开文件夹')}
        </button>
        {root && (
          <button
            type="button"
            aria-label={tr('文件夹操作')}
            title={tr('新建文件或文件夹')}
            onClick={() => action([])}
          >
            ＋
          </button>
        )}
        {root && (
          <button
            type="button"
            aria-label={tr('刷新文件树')}
            onClick={() => setRefresh((current) => current + 1)}
          >
            ↻
          </button>
        )}
      </div>
      {!root ? (
        <p className="sidebar-empty">{tr('选择一个文件夹，浏览本地文档。')}</p>
      ) : (
        <>
          <div className="file-browser-filter">
            <select
              aria-label={tr('文件树过滤')}
              value={mode}
              onChange={(event) => setMode(event.target.value as FolderFilter['mode'])}
            >
              <option value="normal">{tr('隐藏文件不可见')}</option>
              <option value="all">{tr('全部文件')}</option>
              <option value="glob">{tr('自定义 glob')}</option>
            </select>
            {mode === 'glob' && (
              <>
                <input
                  aria-label={tr('文件 glob')}
                  value={pattern}
                  maxLength={1024}
                  onChange={(event) => setPattern(event.target.value)}
                />
                <small>{tr('匹配相对路径；文件夹保留以供浏览。')}</small>
              </>
            )}
          </div>
          {error && (
            <p role="alert" className="file-browser-error">
              {error}
            </p>
          )}
          {truncated && (
            <p role="status" className="file-browser-error">
              {tr('目录超过 100,000 项，仅显示已读取部分。')}
            </p>
          )}
          <div
            ref={tree}
            role="tree"
            aria-label={tr('文件夹内容')}
            tabIndex={0}
            className="file-tree"
            onContextMenu={(event) => {
              event.preventDefault();
              action([]);
            }}
            aria-busy={loading.size > 0}
            aria-activedescendant={
              visible.some((row) => row.key === selected) ? id(selected) : undefined
            }
            onScroll={(event) => setScroll(event.currentTarget.scrollTop)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              const current = rows.find((row) => row.key === selected);
              if (
                (event.ctrlKey || event.metaKey) &&
                event.shiftKey &&
                event.key.toLowerCase() === 'c' &&
                current
              ) {
                event.preventDefault();
                event.stopPropagation();
                action(current.segments, 'copyPath');
                return;
              }
              if (
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                [
                  'F2',
                  'Delete',
                  'ContextMenu',
                  'Insert',
                  ...(event.shiftKey ? ['F10'] : []),
                ].includes(event.key)
              ) {
                event.preventDefault();
                event.stopPropagation();
                if (event.key === 'Insert')
                  action(
                    current?.kind === 'directory'
                      ? current.segments
                      : (current?.segments.slice(0, -1) ?? []),
                    event.shiftKey ? 'newFolder' : 'newFile',
                  );
                else if (current)
                  action(
                    current.segments,
                    event.key === 'F2' ? 'rename' : event.key === 'Delete' ? 'trash' : undefined,
                  );
                else if (event.key === 'ContextMenu' || event.key === 'F10') action([]);
                return;
              }
              if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey)
                return;
              const index = Math.max(
                  0,
                  rows.findIndex((row) => row.key === selected),
                ),
                row = rows[index];
              if (
                [
                  'ArrowDown',
                  'ArrowUp',
                  'Home',
                  'End',
                  'ArrowRight',
                  'ArrowLeft',
                  'Enter',
                ].includes(event.key)
              ) {
                event.preventDefault();
                event.stopPropagation();
                if (!row && loading.has(keyOf([]))) {
                  const pending = pendingNavigation.current;
                  if (event.key === 'Home') pending.index = 0;
                  if (event.key === 'End') pending.index = -1;
                  if (event.key === 'ArrowDown' && pending.index !== -1) pending.index += 1;
                  if (event.key === 'ArrowUp' && pending.index !== 0) pending.index -= 1;
                  pending.expand = event.key === 'ArrowRight';
                  return;
                }
                if (event.key === 'ArrowDown') focus(Math.min(rows.length - 1, index + 1));
                else if (event.key === 'ArrowUp') focus(Math.max(0, index - 1));
                else if (event.key === 'Home') focus(0);
                else if (event.key === 'End') focus(rows.length - 1);
                else if (row && event.key === 'Enter') open(row);
                else if (row && event.key === 'ArrowRight' && row.kind === 'directory') {
                  if (!expanded.has(row.key)) void toggle(row);
                  else if (rows[index + 1]?.level > row.level) focus(index + 1);
                } else if (row && event.key === 'ArrowLeft') {
                  if (expanded.has(row.key)) void toggle(row);
                  else {
                    const parent = rows.findIndex(
                      (candidate) => candidate.key === keyOf(row.segments.slice(0, -1)),
                    );
                    if (parent >= 0) focus(parent);
                  }
                }
              } else if (event.key.length === 1 && rows.length) {
                const now = performance.now();
                typeahead.current = {
                  text:
                    (now - typeahead.current.time < 700 ? typeahead.current.text : '') +
                    event.key.toLocaleLowerCase(),
                  time: now,
                };
                for (let step = 1; step <= rows.length; step++) {
                  const next = (Math.max(0, index) + step) % rows.length;
                  if (rows[next].name.toLocaleLowerCase().startsWith(typeahead.current.text)) {
                    focus(next);
                    break;
                  }
                }
              }
            }}
          >
            <div role="presentation" style={{ height: start * rowHeight }} />
            {visible.map((row) => (
              <div
                key={row.key}
                id={id(row.key)}
                role="treeitem"
                aria-level={row.level}
                aria-posinset={row.position}
                aria-setsize={row.siblings}
                aria-selected={row.key === selected}
                aria-disabled={!row.accessible}
                aria-expanded={row.kind === 'directory' ? expanded.has(row.key) : undefined}
                className={`file-tree-row${row.hidden ? ' hidden-file' : ''}`}
                title={row.segments.join('/')}
                style={{ height: rowHeight, paddingLeft: 8 + (row.level - 1) * 14 }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  tree.current?.focus();
                  setSelected(row.key);
                  action(row.segments);
                }}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  tree.current?.focus();
                  setSelected(row.key);
                  open(row);
                }}
              >
                <span aria-hidden="true" className="file-tree-glyph">
                  {loading.has(row.key)
                    ? '·'
                    : row.kind === 'directory'
                      ? expanded.has(row.key)
                        ? '⌄'
                        : '›'
                      : '·'}
                </span>
                <span className="file-tree-name">{row.name}</span>
                {!row.accessible && <span aria-label={tr('不可访问')}>⊘</span>}
              </div>
            ))}
            <div
              role="presentation"
              style={{ height: Math.max(0, rows.length - end) * rowHeight }}
            />
            {!rows.length && (
              <p className="sidebar-empty">
                {loading.size
                  ? tr('正在读取…')
                  : error
                    ? tr('读取失败，可刷新重试。')
                    : tr('没有匹配的文件。')}
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
});
