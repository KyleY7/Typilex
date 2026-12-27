import { matchQuickOpen, type QuickOpenItem } from '../../shared/quick-open';
import { pageSize, type IndexCommand, type IndexProgress, type IndexPage } from './folder-index';

const items: QuickOpenItem[] = [];
let query = '',
  offset = 0,
  progress: IndexProgress = { complete: false, truncated: false, skipped: 0 };
let timer: ReturnType<typeof setTimeout> | undefined;
let request = 0,
  exclude = new Set<string>();
function publish() {
  timer = undefined;
  const candidates = exclude.size
    ? items.filter((item) => !item.path || !exclude.has(item.path))
    : items;
  const matches = query.trim() ? matchQuickOpen(candidates, query) : candidates;
  self.postMessage({
    request,
    items: matches.slice(offset, offset + pageSize),
    total: matches.length,
    query,
    offset,
    progress,
  } satisfies IndexPage);
}
self.onmessage = ({ data }: MessageEvent<IndexCommand>) => {
  if (data.type === 'query') {
    query = data.query;
    offset = data.offset;
    request = data.request;
    exclude = new Set(data.exclude);
  } else {
    items.push(...data.items);
    progress = data.progress;
    if (!progress.complete && timer !== undefined) return;
  }
  clearTimeout(timer);
  timer = setTimeout(publish, data.type === 'query' ? 35 : progress.complete ? 0 : 150);
};
