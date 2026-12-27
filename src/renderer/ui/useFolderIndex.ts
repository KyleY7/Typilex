import { tr } from '../../shared/i18n';
import { useLayoutEffect, useRef, useState } from 'react';
import type { FolderRoot } from '../../shared/folders';
import type { WorkspaceController } from '../editor/workspace';
import { scanFolder, type IndexCommand, type IndexPage } from './folder-index';
const none: string[] = [];

export function useFolderIndex(
  controller: WorkspaceController,
  root: FolderRoot | null,
  windows: boolean,
  query: string,
  offset: number,
  refresh = 0,
  exclude = none,
) {
  const [result, setResult] = useState<IndexPage>();
  const request = useRef(0);
  const worker = useRef<Worker>();
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    if (!root) return;
    setFailed(false);
    const abort = new AbortController();
    let current: Worker;
    try {
      current = new Worker(new URL('./folder-index-worker.ts', import.meta.url), {
        type: 'module',
      });
    } catch {
      setFailed(true);
      return;
    }
    worker.current = current;
    current.onmessage = ({ data }: MessageEvent<IndexPage>) => {
      if (!abort.signal.aborted && data.request === request.current) setResult(data);
    };
    function stop() {
      abort.abort();
      current.terminate();
      worker.current = undefined;
    }
    function fail() {
      if (abort.signal.aborted) return;
      stop();
      setResult(undefined);
      setFailed(true);
    }
    current.onerror = fail;
    current.onmessageerror = fail;
    void scanFolder(
      root,
      windows,
      (request) => controller.readFolder(request),
      abort.signal,
      (command) => current.postMessage(command),
    ).catch(fail);
    return stop;
  }, [controller, root, windows, refresh]);
  useLayoutEffect(() => {
    setResult(undefined);
    worker.current?.postMessage({
      type: 'query',
      query,
      offset,
      request: ++request.current,
      exclude,
    } satisfies IndexCommand);
  }, [root, windows, query, offset, refresh, controller, exclude]);
  const page = root && result?.query === query && result.offset === offset ? result : undefined;
  const progress = page?.progress;
  const message = !root
    ? ''
    : failed
      ? tr('无法启动文件名索引。')
      : (progress?.error ??
        [
          !progress?.complete ? tr('正在读取文件夹…') : '',
          progress?.truncated ? tr('已达到索引上限，仅列出部分文件。') : '',
          progress?.skipped ? tr('有 ') + progress.skipped + tr(' 个项目未能读取。') : '',
        ]
          .filter(Boolean)
          .join(' '));
  return {
    items: page?.items ?? [],
    total: page?.total ?? 0,
    message,
    pending: !!root && !failed && !progress?.complete,
  };
}
