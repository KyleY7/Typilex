import { describe, expect, it } from 'vitest';
import { Text } from '@codemirror/state';
import { boundedInputWindow } from '../../src/shared/input-window';

describe('bounded native input window', () => {
  it.each([
    ['', 0, { from: 0, to: 0 }],
    ['one\ntwo\nthree', 5, { from: 4, to: 7 }],
    ['one\ntwo\nthree', 4, { from: 4, to: 7 }],
    ['one\ntwo\nthree', 3, { from: 0, to: 3 }],
    ['\n\n', 0, { from: 0, to: 0 }],
    ['\n\n', 1, { from: 1, to: 1 }],
    ['\n\n', 2, { from: 2, to: 2 }],
  ] as const)('keeps source-line boundaries for %j at %i', (source, head, expected) => {
    expect(boundedInputWindow(Text.of(source.split('\n')), head)).toEqual(expected);
  });
  it('preserves Unicode boundaries without flattening long lines or reading the document', () => {
    let cases = 0;
    for (const source of [
      'abc',
      '首行\n😀正文\n尾',
      'a😀中文é'.repeat(20000),
      '正文😀\n'.repeat(20000),
    ]) {
      const text = Text.of(source.split('\n'));
      for (let seed = 0; seed < 512; seed++) {
        const head = Math.min(source.length, Math.floor((seed * (source.length + 1)) / 512));
        const reads: number[] = [];
        const result = boundedInputWindow(
          {
            length: text.length,
            sliceString(from, to) {
              reads.push(to - from);
              return text.sliceString(from, to);
            },
          },
          head,
        );
        expect(result.from).toBeLessThanOrEqual(head);
        expect(result.to).toBeGreaterThanOrEqual(head);
        expect(reads).toHaveLength(1);
        expect(reads[0]).toBeLessThanOrEqual(258);
        expect(source.slice(result.from, result.to)).not.toContain('\n');
        for (const boundary of [result.from, result.to]) {
          const before = source.charCodeAt(boundary - 1),
            after = source.charCodeAt(boundary);
          expect(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff).toBe(
            false,
          );
        }
        cases++;
      }
    }
    expect(cases).toBe(2048);
  });
});
