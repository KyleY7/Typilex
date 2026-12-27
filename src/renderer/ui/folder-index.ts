import type { FolderListing, FolderReadRequest, FolderRoot } from '../../shared/folders';
import type { QuickOpenItem } from '../../shared/quick-open';

export const pageSize = 80;
export interface IndexPage {
  request: number;
  items: QuickOpenItem[];
  total: number;
  offset: number;
  query: string;
  progress: IndexProgress;
}
export interface IndexProgress {
  complete: boolean;
  truncated: boolean;
  skipped: number;
  error?: string;
}
export type IndexCommand =
  | { type: 'append'; items: QuickOpenItem[]; progress: IndexProgress }
  | { type: 'query'; query: string; offset: number; request: number; exclude: string[] };

/** Walk only ordinary children. Never fan out through directory aliases or read file contents. */
export async function scanFolder(
  root: FolderRoot,
  windows: boolean,
  read: (request: FolderReadRequest) => Promise<FolderListing>,
  signal: AbortSignal,
  send: (command: IndexCommand) => void,
  limit = 100000,
): Promise<void> {
  const sep = windows ? '\\' : '/';
  const prefix = root.path.endsWith(sep) ? root.path : root.path + sep;
  const queue: string[][] = [[]];
  const progress: IndexProgress = { complete: false, truncated: false, skipped: 0 };
  let visited = 0,
    length = 0;
  for (let i = 0; i < queue.length && !signal.aborted; i++) {
    const segments = queue[i];
    let listing: FolderListing;
    try {
      listing = await read({ rootId: root.id, segments, filter: { mode: 'normal' } });
    } catch (failure) {
      if (signal.aborted) return;
      if (!i) {
        progress.error = failure instanceof Error ? failure.message : String(failure);
        break;
      }
      progress.skipped++;
      continue;
    }
    if (signal.aborted) return;
    progress.truncated ||= listing.truncated;
    let items: QuickOpenItem[] = [];
    for (const entry of listing.entries) {
      if (++visited > limit || (length += entry.segments.join(sep).length) > 8 * 1024 * 1024) {
        progress.truncated = true;
        send({ type: 'append', items, progress: { ...progress, complete: true } });
        return;
      }
      if (!entry.accessible || entry.link || entry.hidden) continue;
      if (entry.segments.length > 256) {
        progress.skipped++;
        continue;
      }
      if (entry.kind === 'directory') queue.push(entry.segments);
      else if (entry.kind === 'file') {
        items.push({
          key: 'folder-' + root.id + '-' + visited,
          name: entry.name,
          path: prefix + entry.segments.join(sep),
          folder: { rootId: root.id, segments: entry.segments },
        });
        if (items.length >= 1000) {
          send({ type: 'append', items, progress: { ...progress } });
          items = [];
          await new Promise((resolve) => setTimeout(resolve, 0));
          if (signal.aborted) return;
        }
      }
    }
    if (items.length) send({ type: 'append', items, progress: { ...progress } });
  }
  if (!signal.aborted)
    send({ type: 'append', items: [], progress: { ...progress, complete: true } });
}
