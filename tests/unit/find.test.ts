import { expect, it } from 'vitest';
import { findMatches } from '../../src/shared/find';
it('caps repeated capture expansion before allocating the replacement', () => {
  expect(
    findMatches({ ...base, text: 'a'.repeat(65536), query: '(a+)', replacement: '$1'.repeat(5000) })
      .error,
  ).toContain('过大');
});
const base = {
  text: '😀x',
  offset: 12,
  regex: true,
  sensitive: false,
  query: '(?=.)',
  replacement: '!',
};
it('advances zero-width matches by code point and retains UTF16 anchors', () => {
  expect(findMatches(base).hits).toEqual([
    { from: 12, to: 12, insert: '!' },
    { from: 14, to: 14, insert: '!' },
  ]);
  expect(findMatches({ ...base, query: '$' }).hits).toEqual([{ from: 15, to: 15, insert: '!' }]);
});
it('expands named and numbered groups only in regex mode', () => {
  expect(
    findMatches({ ...base, query: '(?<name>x)', replacement: '$$:$1:$&:$<name>' }).hits[0].insert,
  ).toBe('$:x:x:x');
  expect(
    findMatches({ ...base, regex: false, text: '[.*]', query: '.*', replacement: '$&' }).hits[0]
      .insert,
  ).toBe('$&');
});
it('marks incomplete results and handles invalid expressions', () => {
  expect(findMatches({ ...base, text: 'a'.repeat(100001) }).truncated).toBe(true);
  expect(findMatches({ ...base, query: '(' }).error).toBeTruthy();
});
