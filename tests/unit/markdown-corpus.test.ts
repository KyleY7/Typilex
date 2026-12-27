import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { EditorSelection, EditorState, Text } from '@codemirror/state';
import { IterMode, type Tree } from '@lezer/common';
import manifest from '../fixtures/corpus/manifest.json';
import { parseLineEndings } from '../../src/shared/eol';
import {
  parseSourceSnapshot,
  serializeSourceSnapshot,
  sourceTree,
} from '../../src/shared/markdown/source-snapshot';
import { createSourceParser } from '../../src/shared/markdown/source-parser';
import {
  defaultSyntaxOptions,
  syntaxConfiguration,
  syntaxFeatures,
  updateSyntaxOptions,
} from '../../src/shared/markdown/syntax-options';
import {
  defaultFormattingOptions,
  updateFormattingOptions,
} from '../../src/shared/markdown/formatting-options';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import {
  livePreview,
  previewState,
  setSourceMode,
} from '../../src/renderer/editor/live-preview/runtime';
import { syntaxTree } from '@codemirror/language';

const directory = resolve('tests/fixtures/corpus');
const portable = createSourceParser(),
  editing = createMarkdownSupport().language.parser;
function outline(tree: Tree) {
  const result: Array<{ name: string; from: number; to: number; depth: number }> = [];
  const cursor = tree.cursor(IterMode.IgnoreMounts);
  do {
    let depth = 0;
    for (let parent = cursor.node.parent; parent; parent = parent.parent) depth++;
    result.push({ name: cursor.name, from: cursor.from, to: cursor.to, depth });
  } while (cursor.next());
  return result;
}
describe('100 independent, byte-fixed Markdown grammar files', () => {
  it('requires exactly the manifest files, distinct source hashes and all 25 categories', () => {
    const actual = readdirSync(directory)
      .filter((file) => file.endsWith('.md') && file !== 'README.md')
      .sort();
    expect(manifest.cases).toHaveLength(100);
    expect(actual).toEqual(manifest.cases.map((entry) => entry.file).sort());
    expect(new Set(manifest.cases.map((entry) => entry.sha256)).size).toBe(100);
    expect(new Set(manifest.cases.map((entry) => entry.category)).size).toBe(25);
    expect(manifest.cases.map((entry) => entry.id)).toEqual(
      Array.from({ length: 100 }, (_, i) => String(i + 1).padStart(3, '0')),
    );
  });
  for (const entry of manifest.cases) {
    it(`${entry.id} ${entry.file}: structure, clone round-trip, modes and source positions`, () => {
      const bytes = readFileSync(resolve(directory, entry.file)),
        source = bytes.toString('utf8');
      expect(bytes.length).toBe(entry.bytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(entry.sha256);
      const parsed = parseLineEndings(source),
        logical = parsed.text;
      const tree = portable.parse(logical),
        expected = outline(tree),
        names = new Set(expected.map((node) => node.name));
      for (const name of entry.nodes) expect(names.has(name), `required ${name}`).toBe(true);
      for (const name of entry.absent) expect(names.has(name), `forbidden ${name}`).toBe(false);
      expect(outline(editing.parse(logical))).toEqual(expected);
      const snapshot = parseSourceSnapshot(source);
      expect(Object.hasOwn(snapshot, 'source')).toBe(false);
      expect(Object.isFrozen(snapshot.root.parts)).toBe(true);
      expect(Buffer.from(serializeSourceSnapshot(structuredClone(snapshot)), 'utf8')).toEqual(
        bytes,
      );
      const doc = Text.of(logical.split('\n'));
      expect(sourceTree(doc, tree)).toEqual(snapshot.root);
      let state = EditorState.create({
        doc: logical,
        extensions: [createMarkdownSupport(), livePreview()],
      });
      const original = state.doc;
      for (const position of new Set([0, Math.floor(logical.length / 2), logical.length])) {
        state = state.update({
          selection: EditorSelection.cursor(position),
          effects: setSourceMode.of(true),
        }).state;
        expect(state.field(previewState).decisions).toEqual({
          hiddenRanges: [],
          styleMarks: [],
          blockWidgets: [],
          inlineWidgets: [],
        });
        state = state.update({ effects: setSourceMode.of(false) }).state;
        const result = state.field(previewState).decisions;
        for (const range of [
          ...result.hiddenRanges,
          ...result.styleMarks,
          ...result.blockWidgets,
          ...result.inlineWidgets,
        ]) {
          expect(range.from).toBeGreaterThanOrEqual(0);
          expect(range.to).toBeGreaterThanOrEqual(range.from);
          expect(range.to).toBeLessThanOrEqual(logical.length);
        }
        expect(state.doc).toBe(original);
        expect(state.doc.toString()).toBe(logical);
        expect(outline(syntaxTree(state))).toEqual(expected);
      }
    });
  }
  for (const [feature] of syntaxFeatures) {
    it(`${feature}: all 100 outer trees agree when this syntax is disabled`, () => {
      const options = updateSyntaxOptions(defaultSyntaxOptions, { [feature]: false }),
        grammar = syntaxConfiguration(options);
      const independent = createSourceParser(options),
        inEditor = createMarkdownSupport({ extensions: grammar }).language.parser;
      for (const entry of manifest.cases) {
        const source = readFileSync(resolve(directory, entry.file), 'utf8'),
          logical = parseLineEndings(source).text;
        expect(outline(inEditor.parse(logical)), entry.file).toEqual(
          outline(independent.parse(logical)),
        );
        expect(serializeSourceSnapshot(parseSourceSnapshot(source, options)), entry.file).toBe(
          source,
        );
      }
    });
  }
  it('all 100 files retain the same tree under loose headings and disabled HTML/autolinks', () => {
    const formatting = updateFormattingOptions(defaultFormattingOptions, { strict: false }),
      syntax = updateSyntaxOptions(defaultSyntaxOptions, { html: false, autolinks: false });
    const independent = createSourceParser(syntax, formatting),
      inEditor = createMarkdownSupport({ extensions: syntaxConfiguration(syntax, formatting) })
        .language.parser;
    for (const entry of manifest.cases) {
      const source = readFileSync(resolve(directory, entry.file), 'utf8'),
        logical = parseLineEndings(source).text;
      expect(outline(inEditor.parse(logical)), entry.file).toEqual(
        outline(independent.parse(logical)),
      );
      expect(serializeSourceSnapshot(parseSourceSnapshot(source, syntax, formatting))).toBe(source);
    }
  });
});
