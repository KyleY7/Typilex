import { describe, expect, it } from 'vitest';
import { Text } from '@codemirror/state';
import { createSourceParser } from '../../src/shared/markdown/source-parser';
import {
  parseSourceSnapshot,
  serializeSourceSnapshot,
  sourceTree,
  type SourceNode,
  type SourceSnapshot,
} from '../../src/shared/markdown/source-snapshot';

describe('source-owned concrete syntax snapshots', () => {
  it('keeps whitespace in explicit gaps and semantic characters in leaf nodes', () => {
    const source = '\n  **甲😀**  \n\nend\t';
    const snapshot = parseSourceSnapshot(source),
      parts = [];
    const pending = [...snapshot.root.parts];
    while (pending.length) {
      const part = pending.shift()!;
      if (part.kind === 'syntax') pending.unshift(...part.parts);
      else parts.push(part);
    }
    expect(parts.map((part) => part.text).join('')).toBe(source);
    expect(parts.some((part) => part.kind === 'gap' && /\s/.test(part.text))).toBe(true);
    expect(parts.find((part) => part.text === '甲😀')).toMatchObject({ to: 8 });
    expect(serializeSourceSnapshot(structuredClone(snapshot))).toBe(source);
  });
  it.each([
    '',
    'a\u0000b',
    '\ud800 x \udfff',
    '\uFEFF# BOM\r\ntext\r\n',
    'a\rb\n\rc\r\nlast',
    '\t\n\n  \t',
  ])('reconstructs exact UTF-16 characters and original endings: %j', (source) => {
    expect(serializeSourceSnapshot(structuredClone(parseSourceSnapshot(source)))).toBe(source);
  });
  it('rejects an explicitly incomplete tree rather than filling its suffix with invented parsed nodes', () => {
    const parser = createSourceParser();
    expect(() => sourceTree(Text.of(['prefix suffix']), parser.parse('prefix'))).toThrow(
      /complete/,
    );
  });
  it('reconstructs a structured clone using leaf contents without a hidden source fallback', () => {
    const snapshot = structuredClone(parseSourceSnapshot('plain'));
    const root: SourceNode = {
      kind: 'syntax',
      name: 'Document',
      from: 0,
      to: 5,
      parts: [{ kind: 'text', from: 0, to: 5, text: 'other' }],
    };
    expect(serializeSourceSnapshot({ ...snapshot, root })).toBe('other');
  });
  it('rejects missing, overlapping, mismatched and cyclic source ownership', () => {
    const snapshot = parseSourceSnapshot('plain');
    const base = { kind: 'text' as const, from: 0, to: 5, text: 'plain' };
    for (const parts of [
      [],
      [{ ...base, from: 1 }],
      [{ ...base, text: 'bad' }],
      [base, base],
      [undefined, base],
    ]) {
      const root = { ...snapshot.root, parts } as unknown as SourceNode;
      expect(() => serializeSourceSnapshot({ ...snapshot, root })).toThrow();
    }
    const cyclic: { kind: 'syntax'; name: string; from: number; to: number; parts: SourceNode[] } =
      { kind: 'syntax', name: 'cycle', from: 0, to: 5, parts: [] };
    cyclic.parts.push(cyclic);
    expect(() => serializeSourceSnapshot({ ...snapshot, root: cyclic })).toThrow(/cyclic/);
  });
  it('walks deep valid partitions without recursive serialization', () => {
    let root: SourceNode = {
      kind: 'syntax',
      name: 'leaf',
      from: 0,
      to: 1,
      parts: [{ kind: 'text', from: 0, to: 1, text: 'X' }],
    };
    for (let depth = 0; depth < 10000; depth++)
      root = { kind: 'syntax', name: 'nested', from: 0, to: 1, parts: [root] };
    const snapshot: SourceSnapshot = { root, newlines: [], defaultLineEnding: 'LF' };
    expect(serializeSourceSnapshot(snapshot)).toBe('X');
  });
});
