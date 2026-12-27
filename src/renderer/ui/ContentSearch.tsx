import { tr } from '../../shared/i18n';
import { useEffect, useRef, useState } from 'react';
import type { SearchRequest, SearchRow, SearchPage } from '../../shared/folder-search';
import type { FolderRoot } from '../../shared/folders';
import type { WorkspaceController } from '../editor/workspace';

async function request(r: SearchRequest) {
  const result = await window.desktop.searchFolder(r);
  if (!result.ok) throw Error(result.error.message);
  return result.value;
}
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));
const labels = {
  running: '搜索中',
  done: '搜索完成',
  error: '搜索失败',
  truncated: '结果已截断',
  cancelled: '已取消',
};
export function ContentSearch({
  controller,
  root,
  readOnly,
}: {
  controller: WorkspaceController;
  root: FolderRoot;
  readOnly: boolean;
}) {
  const [query, setQuery] = useState(''),
    [regex, setRegex] = useState(false),
    [sensitive, setSensitive] = useState(false),
    [nonce, refresh] = useState(0);
  const [rows, setRows] = useState<SearchRow[]>([]),
    [page, setPage] = useState<SearchPage>(),
    [offset, setOffset] = useState(0);
  const [replacement, setReplacement] = useState(''),
    [notice, tell] = useState('');
  const [phase, setPhase] = useState<'search' | 'preview' | 'ready' | 'apply' | 'finished'>(
    'search',
  );
  const [results, show] = useState(new Map<string, string>());
  const id = useRef(''),
    stop = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const rootId = root.id;
  const busy = phase === 'preview' || phase === 'apply';
  useEffect(() => field.current?.focus(), []);
  useEffect(() => {
    const token = crypto.randomUUID();
    id.current = token;
    setOffset(0);
    setRows([]);
    setPage(undefined);
    tell('');
    setPhase('search');
    show(new Map());
    if (!query) return;
    const key = { rootId, id: token };
    async function run() {
      try {
        let p = await request({
          ...key,
          action: 'start',
          query,
          regex,
          sensitive,
          tabs: controller.searchTabs(root.path),
        });
        const all: SearchRow[] = [];
        while (id.current === token) {
          all.push(...p.rows);
          const caughtUp = all.length >= p.total;
          if (caughtUp || all.length - p.rows.length < 80) {
            setPage(caughtUp ? p : { ...p, status: 'running' });
            setRows(all.slice());
            if (caughtUp && p.status !== 'running') return;
          }
          if (caughtUp) {
            await new Promise((resolve) => setTimeout(resolve, 55));
          }
          if (id.current !== token) return;
          p = await request({ ...key, action: 'page', offset: all.length });
        }
      } catch (e) {
        if (id.current === token) {
          tell(reason(e));
          setPage(undefined);
          setRows([]);
        }
      }
    }
    const timer = window.setTimeout(() => void run(), 180);
    return () => {
      clearTimeout(timer);
      id.current = '';
      void window.desktop.searchFolder({ ...key, action: 'cancel' });
    };
  }, [controller, rootId, root.path, query, regex, sensitive, nonce]);
  function reset() {
    setPhase('search');
    show(new Map());
    tell('');
  }
  async function batch(action: 'preview' | 'apply') {
    const token = id.current;
    if (
      readOnly ||
      !token ||
      busy ||
      page?.status !== 'done' ||
      (action === 'apply' && phase !== 'ready')
    )
      return;
    const groups = new Map<string, SearchRow[]>();
    for (const row of rows) {
      const group = groups.get(row.file) ?? [];
      group.push(row);
      groups.set(row.file, group);
    }
    const updates = new Map<string, string>();
    stop.current = false;
    setPhase(action);
    tell('');
    setOffset(0);
    let count = 0;
    for (const [file, hits] of groups) {
      if (token !== id.current) return;
      if (stop.current) {
        updates.set(file, tr('已取消'));
        continue;
      }
      if (action === 'apply' && results.get(file) !== tr('可替换')) {
        updates.set(file, results.get(file) ?? tr('跳过'));
        continue;
      }
      try {
        await controller.replaceFolderMatches(rootId, token, hits, replacement, action);
        updates.set(
          file,
          action === 'preview'
            ? tr('可替换')
            : hits[0].tab
              ? tr('已修改标签，可撤销')
              : tr('已备份并保存'),
        );
        count++;
      } catch (e) {
        updates.set(file, tr('跳过 · ') + reason(e));
      }
      if (updates.size % 20 === 0 && token === id.current) {
        tell(tr('已处理 ') + updates.size + ' / ' + groups.size);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    if (token !== id.current) return;
    show(updates);
    setPhase(action === 'preview' && count && !stop.current ? 'ready' : 'finished');
    tell(
      (stop.current ? tr('已取消 · ') : '') +
        (action === 'preview' ? tr('可替换 ') : tr('已替换 ')) +
        count +
        ' / ' +
        groups.size +
        tr(' 个文件'),
    );
  }
  const preview = phase === 'ready' || phase === 'finished';
  const token = id.current;
  return (
    <>
      <div className="file-browser-filter">
        <input
          className="search-query"
          ref={field}
          aria-label={tr('搜索文件夹正文')}
          placeholder={tr('搜索正文…')}
          maxLength={512}
          value={query}
          disabled={busy}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) refresh((n) => n + 1);
          }}
        />
        <div className="search-options">
          <button disabled={busy} aria-pressed={sensitive} onClick={() => setSensitive(!sensitive)}>
            {tr('区分大小写')}
          </button>
          <button disabled={busy} aria-pressed={regex} onClick={() => setRegex(!regex)}>
            {tr('正则')}
          </button>
          {busy ? (
            <button
              onClick={() => {
                stop.current = true;
              }}
            >
              {tr('停止')}
            </button>
          ) : page?.status === 'running' ? (
            <button
              onClick={() => {
                id.current = '';
                void window.desktop.searchFolder({ rootId, id: token, action: 'cancel' });
                setPage({ ...page, status: 'cancelled' });
              }}
            >
              {tr('取消')}
            </button>
          ) : (
            <button disabled={!query} onClick={() => refresh((n) => n + 1)}>
              {tr('刷新')}
            </button>
          )}
        </div>
        {!readOnly && (
          <>
            <input
              aria-label={tr('文件夹替换文本')}
              placeholder={tr('替换为…（按原文插入）')}
              value={replacement}
              disabled={busy}
              maxLength={4096}
              onChange={(e) => {
                setReplacement(e.target.value);
                reset();
              }}
            />
            <div className="search-options">
              {phase === 'ready' ? (
                <>
                  <button className="apply-replacement" onClick={() => void batch('apply')}>
                    {tr('确认替换')}
                  </button>
                  <button onClick={reset}>{tr('取消预览')}</button>
                </>
              ) : (
                <button
                  disabled={busy || phase === 'finished' || !rows.length || page?.status !== 'done'}
                  onClick={() => void batch('preview')}
                >
                  {tr('预览替换')}
                </button>
              )}
            </div>
          </>
        )}
        <small role="status">
          {page
            ? tr(labels[page.status]) +
              ' · ' +
              rows.length +
              tr(' 处 ') +
              page.message +
              (page.fallback ? tr(' · JS 降级') : '')
            : tr('按行搜索，跳过隐藏项、链接和超过 16 MiB 的磁盘文件。')}
        </small>
        {notice && <small aria-live="polite">{notice}</small>}
        {phase === 'ready' && <small>{tr('打开的标签可撤销，其他文件将备份后写入磁盘。')}</small>}
      </div>
      <div className="search-files content-matches" aria-label={tr('正文结果')} key={offset}>
        {rows.slice(offset, offset + 80).map((hit, index) => {
          const start = Math.min(35, hit.from),
            end = start + hit.to - hit.from;
          return (
            <div key={index}>
              {(!index || hit.file !== rows[offset + index - 1].file) && (
                <div className="match-name">
                  {hit.file}
                  {hit.tab ? tr(' · 标签') : ''}
                  {results.has(hit.file) && <small>{results.get(hit.file)}</small>}
                </div>
              )}
              <button
                disabled={!token || busy || phase !== 'search'}
                onClick={() =>
                  void controller
                    .jumpToMatch(hit, () => id.current === token)
                    .catch((e) => tell(reason(e)))
                }
                title={hit.excerpt}
              >
                <span>
                  {hit.line} {tr('行 ·')} {hit.from + 1}
                  {hit.to > hit.from + 1 ? '–' + hit.to : ''} {tr('列')}
                </span>
                <strong>
                  {hit.excerpt.slice(0, start)}
                  <mark>{hit.excerpt.slice(start, end) || '∣'}</mark>
                  {hit.excerpt.slice(end)}
                </strong>
                {preview && <strong>→ {replacement || tr('删除匹配内容')}</strong>}
              </button>
            </div>
          );
        })}
      </div>
      {rows.length > 80 && (
        <div className="file-pages">
          <button disabled={!offset} onClick={() => setOffset(offset - 80)}>
            {tr('上一页')}
          </button>
          {offset / 80 + 1}
          <button disabled={offset + 80 >= rows.length} onClick={() => setOffset(offset + 80)}>
            {tr('下一页')}
          </button>
        </div>
      )}
    </>
  );
}
