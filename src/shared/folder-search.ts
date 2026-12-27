export type SearchRequest = { rootId: string; id: string } & (
  | {
      action: 'start';
      query: string;
      regex: boolean;
      sensitive: boolean;
      tabs: { id: string; revision: number; text: string }[];
    }
  | { action: 'page'; offset: number }
  | { action: 'cancel' }
  | { action: 'preview' | 'apply'; file: string; replacement: string }
);
export interface SearchRow {
  file: string;
  line: number;
  from: number;
  to: number;
  excerpt: string;
  tab?: string;
  revision?: number;
}
export interface SearchPage {
  rows: SearchRow[];
  total: number;
  status: 'running' | 'done' | 'truncated' | 'error' | 'cancelled';
  message: string;
  firstMs?: number;
  elapsedMs: number;
  fallback: boolean;
}
