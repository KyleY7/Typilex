import { it, expect } from 'vitest';
import { EditorSelection, Text } from '@codemirror/state';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { renderDecisions } from '../../src/renderer/editor/live-preview/decisions';
import { htmlImage, htmlMarkup, markdownMarkup } from '../../src/shared/markdown/image-markup';
import { parseExportMarkdown } from '../../src/shared/markdown/export-parser';
import { defaultSyntaxOptions } from '../../src/shared/markdown/syntax-options';
import { defaultFormattingOptions } from '../../src/shared/markdown/formatting-options';
const image = { source: 'test%20file.png', alt: 'a&b "示例"', width: 320, title: 'hi' };
it.each(['', 'before '])('safe HTML image preview and export %s', (prefix) => {
  const tag = htmlMarkup(image);
  expect(htmlImage(tag)).toEqual(image);
  const source = prefix + tag + '\n\nend';
  const doc = Text.of(source.split('\n'));
  const tree = createMarkdownSupport().language.parser.parse(source);
  const result = renderDecisions(doc, tree, EditorSelection.single(doc.length), {
    sourceMode: false,
  });
  expect(result.inlineWidgets[0]?.image).toMatchObject({ source: image.source, width: 320 });
  const exported = parseExportMarkdown(source, defaultSyntaxOptions, defaultFormattingOptions);
  expect(exported.values.images[0]).toMatchObject(image);
  expect(markdownMarkup(image)).toContain('](test%20file.png "hi")');
});
it.each([
  '<img alt="x" src="a" onerror="x" />',
  '<img src="a" src="b" alt="c">',
  '<img src="x" alt="" width="0">',
  '<img alt="x" src="a" style="display:none">',
])('rejects unsafe or duplicate attributes %s', (tag) => expect(htmlImage(tag)).toBeUndefined());
