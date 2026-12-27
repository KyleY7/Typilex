import { describe, it, expect } from 'vitest';
import { Text } from '@codemirror/state';
import { createSourceParser } from '../../src/shared/markdown/source-parser';
import { codeSpanSource } from '../../src/shared/markdown/code-span-source';
import { parseExportMarkdown } from '../../src/shared/markdown/export-parser';
import { defaultSyntaxOptions } from '../../src/shared/markdown/syntax-options';
import { defaultFormattingOptions } from '../../src/shared/markdown/formatting-options';
import type { Token } from 'markdown-it';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import manifest from '../fixtures/corpus/manifest.json';
import { parseLineEndings } from '../../src/shared/eol';
import {
  syntaxFeatures,
  updateSyntaxOptions,
  type SyntaxOptions,
} from '../../src/shared/markdown/syntax-options';

const flatten = (tokens: readonly Token[]): Token[] =>
  tokens.flatMap((t) => [t, ...flatten(t.children ?? [])]);
function compare(source: string, syntax: SyntaxOptions = defaultSyntaxOptions) {
  const doc = Text.of(source.split('\n')),
    tree = createSourceParser(syntax, defaultFormattingOptions).parse(source),
    values: string[] = [];
  tree.iterate({
    enter(n) {
      if (n.name === 'InlineCode') {
        const value = codeSpanSource(doc, n.node);
        if (value) {
          let out = '',
            at = value.from;
          for (const e of value.edits) {
            expect(e.from).toBeGreaterThanOrEqual(at);
            out += doc.sliceString(at, e.from) + e.text;
            at = e.to;
          }
          out += doc.sliceString(at, value.to);
          expect(out).toBe(value.text);
          values.push(value.text);
        }
        return false;
      }
    },
  });
  const exported = flatten(parseExportMarkdown(source, syntax, defaultFormattingOptions).tokens)
    .filter((t) => t.type === 'code_inline')
    .map((t) => t.content);
  expect(values).toEqual(exported);
  expect(doc.toString()).toBe(source);
}
describe('logical code spans independently compared with markdown-it', () => {
  it('compares padding, tabs and Unicode under nested container continuations', () => {
    for (const [first, next] of [
      ['', ''],
      ['> ', '> '],
      ['> > ', '> > '],
      ['- ', '  '],
      ['123. ', '     '],
      ['> - ', '>   '],
      ['- > ', '  > '],
      ['[^n]: ', '    '],
      ['[^n]: - ', '      '],
    ])
      for (const body of ['甲😀乙', ' x ', '   ', ' \u00a0 ', '\tx\t', '`a`'])
        for (const middle of ['', ' ', '  ', '\t']) {
          const source = first + '``' + body + '\n' + next + middle + body + '``';
          try {
            compare(source);
          } catch (error) {
            throw new Error(JSON.stringify({ first, next, body, middle, source }), {
              cause: error,
            });
          }
        }
  });
  it.each([
    '`simple`',
    '` x `',
    '`   `',
    '` \u00a0 `',
    '`` `a` ``',
    '`a\nb`',
    '`\na\n`',
    '`a\n  b`',
    '> ` x\n> y `',
    '> `a\n>   b`',
    '- `a\n  b`',
    '- `a\n    b`',
    '- `a\n\tb`',
    '> - `a\n>   b`',
    '- a\n  - `x\n    y`',
    '- a\n\n  > `x\n  > y`',
    'use[^a]\n\n[^a]: ` x\n    y `',
    'use[^a]\n\n[^a]: - ` x\n      y `',
    'use[^a]\n\n[^a]: - `x\n        y`',
    '> [^a]: - `x\n>         y`',
    '![` x `](a)',
    '| A |\n| - |\n| `a\\|b` |',
  ])('%s', (source) => {
    compare(source);
  });
  for (const feature of ['default', ...syntaxFeatures.map((f) => f[0])] as const)
    it('all 100 corpus files: ' + feature, () => {
      const syntax =
        feature === 'default'
          ? defaultSyntaxOptions
          : updateSyntaxOptions(defaultSyntaxOptions, { [feature]: false });
      for (const entry of manifest.cases) {
        const source = parseLineEndings(
          readFileSync(resolve('tests/fixtures/corpus', entry.file), 'utf8'),
        ).text;
        try {
          compare(source, syntax);
        } catch (error) {
          throw new Error(entry.file, { cause: error });
        }
      }
    });
});
