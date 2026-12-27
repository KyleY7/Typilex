import type { Text } from '@codemirror/state';

export interface DocumentCount {
  words: number;
  han: number;
  characters: number;
  nonWhitespace: number;
  lines: number;
}

const separator = /[\t-\r\p{Z}]/u;
const printable = /[\p{L}\p{M}\p{N}\p{P}\p{S}]/u;
const ideograph = /[\p{Unified_Ideograph}〇]/u;
const whitespace = /\p{White_Space}/u;

// Count the logical source, independent of markup visibility or disk encoding.
export function* countDocument(doc: Text): Generator<void, DocumentCount> {
  const result = { words: 0, han: 0, characters: 0, nonWhitespace: 0, lines: doc.lines };
  let inside = false;
  for (const chunk of doc) {
    for (const char of chunk) {
      if (separator.test(char)) inside = false;
      else if (!inside && char.length === 1 && printable.test(char)) {
        inside = true;
        result.words++;
      }
      if (ideograph.test(char)) result.han++;
      if (!whitespace.test(char)) result.nonWhitespace++;
      if (++result.characters % 16384 === 0) yield;
    }
  }
  return result;
}
