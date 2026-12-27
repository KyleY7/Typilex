import { tr } from '../../shared/i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { WorkspaceController, WorkspaceSnapshot } from '../editor/workspace';
import { matchQuickOpen, type QuickOpenItem } from '../../shared/quick-open';
import { useFolderIndex } from './useFolderIndex';
import { pageSize } from './folder-index';

export function QuickOpen({
  controller,
  snapshot,
}: {
  controller: WorkspaceController;
  snapshot: WorkspaceSnapshot;
}): ReactNode {
  const [query, setQuery] = useState(''),
    [selected, setSelected] = useState<string | null>(null),
    [offset, setOffset] = useState(0),
    [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const activeOption = useRef<HTMLButtonElement>(null);
  const exclude = useMemo(
    () =>
      [...snapshot.tabs, ...snapshot.recentFiles].flatMap((entry) =>
        entry.path ? [entry.path] : [],
      ),
    [snapshot.tabs, snapshot.recentFiles],
  );
  const folder = useFolderIndex(
    controller,
    snapshot.folderRoot,
    snapshot.bootstrap?.platform === 'win32',
    query,
    offset,
    0,
    exclude,
  );
  function changePage(next: number) {
    setOffset(next);
    setSelected(null);
    input.current?.focus();
  }
  useEffect(() => {
    if (!busy) input.current?.focus();
  }, [busy]);
  const paths = new Set(snapshot.tabs.map((tab) => tab.path));
  const items: QuickOpenItem[] = [
    ...snapshot.tabs.map((tab) => ({
      key: 'doc-' + tab.id,
      name: tab.name,
      path: tab.path,
      documentId: tab.id,
    })),
    ...snapshot.recentFiles
      .filter((entry) => !paths.has(entry.path))
      .map((entry) => ({
        key: 'recent-' + entry.id,
        name: entry.name,
        path: entry.path,
        recentId: entry.id,
      })),
  ];
  const matches = offset ? folder.items : matchQuickOpen([...items, ...folder.items], query),
    index = Math.max(
      0,
      matches.findIndex((item) => item.key === selected),
    );
  useEffect(() => {
    activeOption.current?.scrollIntoView({ block: 'nearest' });
  }, [index, query, matches.length, offset]);
  async function choose(item: QuickOpenItem) {
    if (busy) return;
    if (item.documentId) {
      controller.hideQuickOpen();
      controller.activate(item.documentId);
    } else if (item.recentId || item.folder) {
      setBusy(true);
      try {
        if (item.recentId) await controller.openRecent(item.recentId);
        else if (item.folder) await controller.openFolderDocument(item.folder, true);
      } finally {
        setBusy(false);
      }
    }
  }
  async function clear() {
    if (busy) return;
    setBusy(true);
    try {
      await controller.clearRecent();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className="quick-open-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) controller.hideQuickOpen();
      }}
    >
      <section
        className="quick-open"
        role="dialog"
        aria-modal="true"
        aria-label={tr('快速打开')}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape' && !busy) {
            event.preventDefault();
            event.stopPropagation();
            controller.hideQuickOpen();
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setSelected(
              matches[
                (index + (event.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length
              ]?.key ?? null,
            );
          }
          if (event.key === 'Enter' && event.target === input.current && matches[index]) {
            event.preventDefault();
            void choose(matches[index]);
          }
          if (event.key === 'Tab') {
            const focusable = [
              ...event.currentTarget.querySelectorAll<HTMLElement>(
                'input:not(:disabled),button:not(:disabled):not([tabindex="-1"])',
              ),
            ];
            const position = focusable.indexOf(document.activeElement as HTMLElement);
            if (event.shiftKey && position <= 0) {
              event.preventDefault();
              focusable.at(-1)?.focus();
            } else if (!event.shiftKey && position === focusable.length - 1) {
              event.preventDefault();
              focusable[0]?.focus();
            }
          }
        }}
      >
        <div className="quick-open-heading">
          <strong>{tr('快速打开')}</strong>
          <button
            type="button"
            disabled={busy}
            onClick={() => controller.hideQuickOpen()}
            aria-label={tr('关闭快速打开')}
          >
            Esc
          </button>
        </div>
        <input
          ref={input}
          type="search"
          maxLength={512}
          value={query}
          disabled={busy}
          aria-label={tr('搜索文件名或路径')}
          role="combobox"
          aria-expanded="true"
          aria-controls="quick-open-results"
          aria-activedescendant={matches[index]?.key}
          onChange={(event) => {
            setQuery(event.target.value);
            changePage(0);
          }}
          placeholder={tr('输入文件名或路径…')}
        />
        {snapshot.recentError && (
          <p role="alert" className="quick-open-error">
            {snapshot.recentError}
          </p>
        )}
        {snapshot.folderRoot && (
          <div className="file-pages" role="status">
            {offset > 0 && (
              <button type="button" disabled={busy} onClick={() => changePage(offset - pageSize)}>
                {tr('上一页')}
              </button>
            )}
            <span>
              {folder.message ||
                tr('文件夹内另有 ') + folder.total + tr(' 个匹配 · 略过隐藏项和链接')}
              {folder.total > pageSize ? tr(' · 第 ') + (offset / pageSize + 1) + tr(' 页') : ''}
            </span>
            {offset + pageSize < folder.total && (
              <button type="button" disabled={busy} onClick={() => changePage(offset + pageSize)}>
                {tr('下一页')}
              </button>
            )}
          </div>
        )}
        {snapshot.notice?.kind === 'error' && (
          <p className="quick-open-error" role="alert">
            {snapshot.notice.message}
          </p>
        )}
        <div
          id="quick-open-results"
          role="listbox"
          aria-label={tr('文件匹配结果')}
          className="quick-open-results"
        >
          {matches.map((item, i) => (
            <button
              ref={i === index ? activeOption : undefined}
              type="button"
              role="option"
              id={item.key}
              key={item.key}
              tabIndex={-1}
              aria-selected={i === index}
              disabled={busy}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void choose(item)}
            >
              <span>
                <strong>{item.name}</strong>
                <small>{item.path ?? tr('未命名文档')}</small>
              </span>
              <em>{item.documentId ? tr('已打开') : item.recentId ? tr('最近') : tr('文件夹')}</em>
            </button>
          ))}
          {!matches.length && !folder.pending && (
            <p className="quick-open-empty">{tr('没有匹配文件。可用 Ctrl+O 选择其他文档。')}</p>
          )}
        </div>
        <footer>
          <span>{tr('↑↓ 选择 · Enter 打开')}</span>
          <button
            type="button"
            disabled={busy || (!snapshot.recentFiles.length && !snapshot.recentError)}
            onClick={() => void clear()}
          >
            {tr('清空最近文件')}
          </button>
        </footer>
      </section>
    </div>
  );
}
