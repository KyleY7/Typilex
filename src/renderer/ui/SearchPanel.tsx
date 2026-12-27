import { tr } from '../../shared/i18n';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import type { WorkspaceController } from '../editor/workspace';
import type { FolderRoot } from '../../shared/folders';
import { useFolderIndex } from './useFolderIndex';
import { pageSize } from './folder-index';
import { ContentSearch } from './ContentSearch';

export const SearchPanel = memo(function SearchPanel({
  controller,
  root,
  windows,
  paused,
  readOnly,
}: {
  controller: WorkspaceController;
  root: FolderRoot | null;
  windows: boolean;
  paused: boolean;
  readOnly: boolean;
}): ReactNode {
  const [content, setContent] = useState(false);
  const [query, setQuery] = useState(''),
    [offset, setOffset] = useState(0),
    [refresh, setRefresh] = useState(0),
    [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<HTMLButtonElement>(null);
  const { items, total, message, pending } = useFolderIndex(
    controller,
    paused || content ? null : root,
    windows,
    query,
    offset,
    refresh,
  );
  const index = Math.min(selected, items.length - 1);
  useEffect(() => {
    input.current?.focus();
  }, [root, content]);
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest' });
  }, [index, offset, query]);
  function changePage(next: number) {
    setOffset(next);
    setSelected(0);
    input.current?.focus();
  }
  return (
    <section className="file-browser" aria-label={tr('搜索面板')}>
      <div className="file-browser-heading">
        <strong title={root?.path}>{root?.name ?? tr('搜索范围')}</strong>
        <button type="button" onClick={() => void controller.run('file.openFolder')}>
          {tr('打开文件夹')}
        </button>
        {root && !content && (
          <button
            type="button"
            aria-label={tr('刷新文件名索引')}
            onClick={() => {
              changePage(0);
              setRefresh((value) => value + 1);
            }}
          >
            ↻
          </button>
        )}
      </div>
      {root && (
        <div className="search-scope">
          <button aria-pressed={!content} onClick={() => setContent(false)}>
            {tr('文件名')}
          </button>
          <button aria-pressed={content} onClick={() => setContent(true)}>
            {tr('正文')}
          </button>
        </div>
      )}
      {root && content ? (
        <ContentSearch root={root} controller={controller} readOnly={readOnly} />
      ) : root ? (
        <>
          <div className="file-browser-filter">
            <input
              ref={input}
              className="search-query"
              type="search"
              aria-label={tr('搜索文件夹内的文件名')}
              placeholder={tr('文件名或路径…')}
              maxLength={512}
              value={query}
              role="combobox"
              aria-controls="sidebar-matches"
              aria-expanded="true"
              aria-activedescendant={items[index] ? 'search-' + items[index].key : undefined}
              onChange={(event) => {
                setQuery(event.target.value);
                changePage(0);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey)
                  return;
                if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                  event.preventDefault();
                  setSelected(
                    Math.max(
                      0,
                      Math.min(items.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)),
                    ),
                  );
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  const target = items[index]?.folder;
                  if (target) void controller.openFolderDocument(target);
                }
              }}
            />
            <small>{tr('按名称和路径查找，跳过隐藏项和链接。')}</small>
            <small role="status">
              {total} {tr('个匹配')} {message}
            </small>
          </div>
          <div
            className="search-files"
            role="listbox"
            id="sidebar-matches"
            aria-label={tr('文件名结果')}
            aria-busy={pending}
          >
            {items.map((item, i) => (
              <button
                key={item.key}
                id={'search-' + item.key}
                type="button"
                role="option"
                aria-selected={index === i}
                ref={index === i ? active : undefined}
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setSelected(i);
                  if (item.folder) void controller.openFolderDocument(item.folder);
                }}
                title={item.path ?? undefined}
              >
                <strong>{item.name}</strong>
                <span>{item.folder?.segments.slice(0, -1).join('/') || root.name}</span>
              </button>
            ))}
          </div>
          {(total > pageSize || offset > 0) && (
            <div className="file-pages">
              <button
                type="button"
                disabled={!offset}
                onClick={() => changePage(offset - pageSize)}
              >
                {tr('上一页')}
              </button>
              <span>{offset / pageSize + 1}</span>
              <button
                type="button"
                disabled={offset + pageSize >= total}
                onClick={() => changePage(offset + pageSize)}
              >
                {tr('下一页')}
              </button>
            </div>
          )}
        </>
      ) : (
        <p className="sidebar-empty">{tr('打开文件夹后，可查找文件名、路径或正文。')}</p>
      )}
    </section>
  );
});
