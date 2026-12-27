import type { FolderReference } from './folders';

export interface QuickOpenItem {
  key: string;
  name: string;
  path: string | null;
  documentId?: string;
  recentId?: string;
  folder?: FolderReference;
}

/** The folder index calls this in its worker. The UI only scores the bounded result page. */
export function matchQuickOpen(items: readonly QuickOpenItem[], query: string): QuickOpenItem[] {
  const words = query
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('\\', '/')
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
  if (!words.length) return [...items];
  function score(text: string, word: string): number | null {
    const exact = text.indexOf(word);
    if (exact >= 0) return exact + (text === word ? -100 : 0);
    let cursor = 0,
      first = -1,
      last = 0;
    for (const character of word) {
      const next = text.indexOf(character, cursor);
      if (next < 0) return null;
      if (first < 0) first = next;
      last = next;
      cursor = next + character.length;
    }
    return 100 + first + last - first - word.length;
  }
  return items
    .map((item, index) => {
      const name = item.name.normalize('NFKC').toLowerCase();
      // Unrelated ancestor directory names must not match every file under a granted root.
      const full = (item.folder?.segments.join('/') ?? item.path ?? item.name)
        .normalize('NFKC')
        .toLowerCase()
        .replaceAll('\\', '/');
      let total = 0;
      for (const word of words) {
        const n = score(name, word),
          p = score(full, word);
        if (n === null && p === null) return { item, index, score: Infinity };
        total += Math.min(n ?? Infinity, p === null ? Infinity : 500 + p);
      }
      return { item, index, score: total };
    })
    .filter((row) => Number.isFinite(row.score))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((row) => row.item);
}
