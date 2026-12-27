import { Text } from '@codemirror/state';
import { it, expect } from 'vitest';
import { countDocument } from '../../src/shared/document-count';
function measure(text: string) {
  const task = countDocument(Text.of(text.split('\n')));
  let step = task.next();
  while (!step.done) step = task.next();
  return step.value;
}
it('counts Unicode scalars and ideographs independently from wc words', () => {
  expect(measure('汉字 𠮷 😀\n〇\tA')).toEqual({
    words: 3,
    han: 4,
    characters: 10,
    nonWhitespace: 6,
    lines: 2,
  });
});
it('preserves empty lines and excludes whitespace in the compact count', () => {
  expect(measure('')).toEqual({ words: 0, han: 0, characters: 0, nonWhitespace: 0, lines: 1 });
  expect(measure('a\u3000b\u00a0c\t\n')).toEqual({
    words: 3,
    han: 0,
    characters: 7,
    nonWhitespace: 3,
    lines: 2,
  });
});
it('does not split a word at a work slice boundary', () => {
  const task = countDocument(Text.of(['x'.repeat(32768) + '中文']));
  expect(task.next().done).toBe(false);
  expect(task.next().done).toBe(false);
  expect(task.next().value).toMatchObject({ words: 1, han: 2, characters: 32770 });
});
