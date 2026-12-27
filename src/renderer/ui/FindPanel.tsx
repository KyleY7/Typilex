import { tr } from '../../shared/i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FindSession, WorkspaceController } from '../editor/workspace';
import type { SearchResult } from '../../shared/find';

interface Props {
  controller: WorkspaceController;
  session: FindSession;
  revision: number;
  readOnly: boolean;
}
export function FindPanel({ controller, session, revision, readOnly }: Props) {
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(session.query);
  const [replacement, setReplacement] = useState('');
  const [replace, setReplace] = useState(session.replace);
  const [sensitive, setSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [scope, setScope] = useState(false);
  const [bounds, setBounds] = useState(session);
  const [index, setIndex] = useState(0);
  const start = useRef(session.from);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    setReplace(session.replace);
    if (session.query) setQuery(session.query);
    setBounds(session);
    setScope(false);
    start.current = session.from;
    field.current?.focus();
    field.current?.select();
  }, [session]);
  const expired = scope && bounds.revision !== revision;
  const request = useMemo(
    () => ({
      session,
      query,
      revision,
      regex,
      sensitive,
      scope,
      bounds,
      replacement: replace ? replacement : '',
    }),
    [session, query, revision, regex, sensitive, scope, bounds, replace, replacement],
  );
  const [result, setResult] = useState<{ request: typeof request; data: SearchResult }>();
  const data = result?.request === request ? result.data : undefined;
  const hits = data?.hits ?? [];
  useEffect(() => {
    if (!request.query || expired) return;
    let worker: Worker | undefined;
    let deadline: number;
    let canceled = false;
    const complete = (data: SearchResult) => {
      worker?.terminate();
      window.clearTimeout(deadline);
      if (canceled) return;
      canceled = true;
      const i = Math.max(
        0,
        data.hits.findIndex((h) => h.from >= start.current),
      );
      setIndex(i);
      setResult({ request, data });
      if (data.hits[i] && document.activeElement?.closest('.find-panel'))
        controller.selectHit(request.session, request.revision, data.hits[i]);
    };
    const fail = () =>
      complete({ hits: [], truncated: false, error: tr('查找失败或超时，请简化表达式。') });
    const timer = window.setTimeout(() => {
      const doc = controller.documentForCount(request.session.id, request.revision);
      if (!doc) return;
      const offset = request.scope ? request.bounds.from : 0;
      const text = doc.sliceString(offset, request.scope ? request.bounds.to : doc.length, '\n');
      try {
        worker = new Worker(new URL('./find-worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (e: MessageEvent<SearchResult>) => complete(e.data);
        worker.onerror = fail;
        deadline = window.setTimeout(fail, 2000);
        worker.postMessage({
          query: request.query,
          replacement: request.replacement,
          regex: request.regex,
          sensitive: request.sensitive,
          text,
          offset,
        });
      } catch {
        fail();
      }
    }, 100);
    return () => {
      canceled = true;
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
      worker?.terminate();
    };
  }, [controller, request, expired]);
  function navigate(direction: number) {
    if (!hits.length) return;
    const next = (index + direction + hits.length) % hits.length;
    if (controller.selectHit(session, revision, hits[next])) {
      setIndex(next);
      start.current = hits[next].from;
      setNotice('');
    }
  }
  function apply(all: boolean) {
    if (readOnly || !hits.length || data?.truncated) return;
    const changes = all ? hits : [hits[index]];
    const next = controller.replaceHits(session, revision, changes);
    if (next === false) {
      setNotice(tr('文档已变化，请重新查找。'));
      return;
    }
    if (scope)
      setBounds({
        ...bounds,
        revision: next,
        to: bounds.to + changes.reduce((sum, h) => sum + h.insert.length - (h.to - h.from), 0),
      });
    const first = changes[0];
    start.current = all
      ? bounds.from
      : first.from + first.insert.length + Number(first.from === first.to);
    setNotice(tr('已替换 ') + changes.length + tr(' 处'));
  }
  return (
    <section
      className="find-panel"
      aria-label={tr('文内查找')}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          controller.closeFind();
        }
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
          e.preventDefault();
          if (e.target === field.current) navigate(e.shiftKey ? -1 : 1);
          else apply(false);
        }
      }}
    >
      <div>
        <button
          type="button"
          aria-label={tr('显示替换')}
          aria-expanded={replace}
          onClick={() => setReplace(!replace)}
        >
          {replace ? '⌄' : '›'}
        </button>
        <input
          ref={field}
          value={query}
          placeholder={tr('查找')}
          aria-label={tr('查找内容')}
          onChange={(e) => {
            setQuery(e.target.value);
            start.current = session.from;
            setNotice('');
          }}
        />
        <button
          type="button"
          aria-label={tr('区分大小写')}
          aria-pressed={sensitive}
          onClick={() => setSensitive(!sensitive)}
        >
          Aa
        </button>
        <button
          type="button"
          aria-label={tr('正则表达式')}
          aria-pressed={regex}
          onClick={() => setRegex(!regex)}
        >
          .*
        </button>
        <button
          type="button"
          disabled={bounds.from === bounds.to}
          aria-pressed={scope}
          onClick={() => setScope(!scope)}
        >
          {tr('仅选区')}
        </button>
        <span role="status">
          {expired
            ? tr('选区已变化，请重新选择')
            : (data?.error && tr(data.error)) ||
              (!query
                ? ''
                : !data
                  ? tr('查找中…')
                  : data.truncated
                    ? tr('结果已截断，请缩小范围')
                    : hits.length
                      ? index + 1 + ' / ' + hits.length
                      : tr('无匹配'))}
        </span>
        <button
          type="button"
          aria-label={tr('上一处')}
          disabled={!hits.length}
          onClick={() => navigate(-1)}
        >
          ↑
        </button>
        <button
          type="button"
          aria-label={tr('下一处')}
          disabled={!hits.length}
          onClick={() => navigate(1)}
        >
          ↓
        </button>
        <button type="button" aria-label={tr('关闭查找')} onClick={controller.closeFind}>
          ×
        </button>
      </div>
      {replace && (
        <div>
          <input
            value={replacement}
            aria-label={tr('替换内容')}
            placeholder={tr('替换为')}
            onChange={(e) => {
              setReplacement(e.target.value);
              setNotice('');
            }}
          />
          <span>{readOnly ? tr('只读模式') : notice}</span>
          <button
            type="button"
            disabled={readOnly || !hits.length || data?.truncated}
            onClick={() => apply(false)}
          >
            {tr('替换')}
          </button>
          <button
            type="button"
            disabled={readOnly || !hits.length || data?.truncated}
            onClick={() => apply(true)}
          >
            {tr('全部替换')}
          </button>
        </div>
      )}
    </section>
  );
}
