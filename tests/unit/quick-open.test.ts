import { describe, expect, it } from 'vitest';
import { matchQuickOpen, type QuickOpenItem } from '../../src/shared/quick-open';
const items: QuickOpenItem[] = [
  { key: 'a', name: 'other.md', path: '/drafts/reports/other.md' },
  { key: 'b', name: 'Report.md', path: '/notes/Report.md' },
  { key: 'c', name: '阅读 笔记.md', path: '/我的文档/阅读 笔记.md' },
  { key: 'd', name: 'resume.md', path: '/notes/resume.md' },
];
describe('quick-open matching', () => {
  it('prefers a filename over a path match while retaining recency for empty searches', () => {
    expect(matchQuickOpen(items, '').map((i) => i.key)).toEqual(['a', 'b', 'c', 'd']);
    expect(matchQuickOpen(items, 'report').map((i) => i.key)).toEqual(['b', 'a']);
    expect(matchQuickOpen(items, 'ＲＥＰＯＲＴ').map((i) => i.key)).toEqual(['b', 'a']);
  });
  it('matches ordered fuzzy letters, Unicode and multiple path terms without mutating entries', () => {
    const before = structuredClone(items);
    expect(matchQuickOpen(items, 'rpt').map((i) => i.key)).toEqual(['b', 'a']);
    expect(matchQuickOpen(items, '我的文档 笔记').map((i) => i.key)).toEqual(['c']);
    expect(matchQuickOpen(items, 'impossible')).toEqual([]);
    expect(items).toEqual(before);
  });
});
