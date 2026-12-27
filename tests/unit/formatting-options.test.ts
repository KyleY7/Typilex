import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { IterMode } from '@lezer/common';
import { codeEditing, setCodeOptions } from '../../src/renderer/editor/code-editing';
import { inputAssist } from '../../src/renderer/editor/input-assist';
import {
  livePreview,
  previewState,
  setPreviewComposing,
  setSourceMode,
} from '../../src/renderer/editor/live-preview/runtime';
import {
  formattingOptions,
  setFormattingOptions,
} from '../../src/renderer/editor/formatting-options';
import { setSyntaxOptions } from '../../src/renderer/editor/syntax-options';
import {
  defaultFormattingOptions,
  updateFormattingOptions,
  type FormattingOptions,
} from '../../src/shared/markdown/formatting-options';
import { paragraphIndentPositions } from '../../src/shared/markdown/paragraph-layout';
import { headingText } from '../../src/shared/markdown/document-outline';
import { outlineState } from '../../src/renderer/editor/outline-state';

function state(source: string, options: Partial<FormattingOptions> = {}) {
  let value = EditorState.create({
    doc: source,
    selection: EditorSelection.cursor(source.length),
    extensions: [codeEditing(() => false), inputAssist(() => false), livePreview()],
  });
  if (Object.keys(options).length)
    value = value.update({ effects: setFormattingOptions.of(options) }).state;
  return value;
}
const decisions = (value: EditorState) => value.field(previewState).decisions;
function headings(value: EditorState) {
  const result: Array<{ from: number; to: number; level: string; text: string }> = [];
  syntaxTree(value).iterate({
    mode: IterMode.IgnoreMounts,
    enter(node) {
      if (/^ATXHeading[1-6]$/.test(node.name))
        result.push({
          from: node.from,
          to: node.to,
          level: node.name.at(-1)!,
          text: headingText(value.doc, node.node),
        });
    },
  });
  return result;
}

describe('strict and relaxed heading grammar', () => {
  for (const [source, text, level] of [
    ['#Title', 'Title', '1'],
    ['##中文😀', '中文😀', '2'],
    ['######six', 'six', '6'],
    ['#\u00a0Hello', 'Hello', '1'],
    ['##\u3000标题', '标题', '2'],
    ['#Title ###', 'Title', '1'],
    ['#Title\u00a0###', 'Title', '1'],
    ['#Title##', 'Title##', '1'],
    ['   #Title', 'Title', '1'],
    ['> #Title', 'Title', '1'],
    ['- #Title', 'Title', '1'],
    ['#**bold**', 'bold', '1'],
  ])
    it(`recognizes relaxed ${JSON.stringify(source)} with exact source coordinates`, () => {
      const input = source + '\n\nend';
      expect(headings(state(input))).toHaveLength(0);
      const relaxed = state(input, { strict: false });
      expect(headings(relaxed)).toEqual([
        { from: source.indexOf('#'), to: source.length, level, text },
      ]);
      expect(relaxed.doc.toString()).toBe(input);
      const restored = relaxed.update({ effects: setFormattingOptions.of({ strict: true }) }).state;
      expect(headings(restored)).toHaveLength(0);
      expect(restored.doc).toBe(relaxed.doc);
    });
  for (const source of [
    '#######literal',
    '    #code',
    '\\#escaped',
    '```\n#code\n```',
    '<div>\n#raw\n</div>',
  ])
    it(`preserves opaque or invalid ${JSON.stringify(source)} in relaxed mode`, () => {
      expect(headings(state(source + '\n\nend', { strict: false }))).toHaveLength(0);
    });
  it('leaves standard headings unchanged in either mode and interrupts a paragraph at a relaxed heading', () => {
    const source = '# normal ###\n\n## two\n\nend';
    expect(headings(state(source, { strict: false }))).toEqual(headings(state(source)));
    expect(headings(state('before\n#Title\n\nend', { strict: false }))).toEqual([
      { from: 7, to: 13, level: '1', text: 'Title' },
    ]);
  });
  it('retains grammar and disabled extensions across code-highlighting changes', () => {
    let value = state('#Title\n\n==text==\n\nend', { strict: false });
    value = value.update({ effects: setSyntaxOptions.of({ highlight: false }) }).state;
    for (const highlighting of [false, true]) {
      value = value.update({ effects: setCodeOptions.of({ highlighting }) }).state;
      expect(headings(value)).toHaveLength(1);
      expect(decisions(value).styleMarks.some((mark) => mark.style === 'highlight')).toBe(false);
    }
  });
});

describe('source-preserving paragraph layout', () => {
  it('collapses only the prose LF to an atomic space without changing source or selection', () => {
    const before = state('甲😀\n**乙**\n\nend'),
      after = before.update({
        effects: setFormattingOptions.of({ preserveSingleNewline: false }),
      }).state;
    expect(decisions(before).inlineWidgets).toHaveLength(0);
    expect(decisions(after).inlineWidgets).toEqual([
      { from: 3, to: 4, kind: 'softbreak', text: ' ', key: 'softbreak:space' },
    ]);
    expect(after.doc).toBe(before.doc);
    expect(after.selection.eq(before.selection, true)).toBe(true);
    expect(syntaxTree(after)).toBe(syntaxTree(before));
    const active = after.update({ selection: EditorSelection.cursor(3) }).state;
    expect(decisions(active).inlineWidgets).toHaveLength(0);
  });
  for (const source of ['left  \nright', 'left' + String.fromCharCode(92) + '\nright'])
    it(`renders a real hard break and never collapses it: ${JSON.stringify(source)}`, () => {
      const value = state(source + '\n\nend', { preserveSingleNewline: false });
      expect(
        decisions(value).inlineWidgets.filter((widget) => widget.kind === 'softbreak'),
      ).toHaveLength(0);
      const widgets = decisions(value).inlineWidgets.filter((widget) => widget.kind === 'break');
      expect(widgets).toHaveLength(1);
      expect(widgets[0]!.text).toBe('\n');
      expect(value.doc.sliceString(widgets[0]!.from, widgets[0]!.to)).toContain('\n');
    });
  for (const source of [
    '`code\ntext`',
    '$code\ntext$',
    '<code>code\ntext</code>',
    '<kbd>code\ntext</kbd>',
    'prefix <?pi title="code\ntext"?> suffix',
    '[label](<target> "title\ntext")',
    '![alt\ntext](/image)',
  ])
    it(`does not collapse protected newlines: ${JSON.stringify(source)}`, () => {
      const value = state(source + '\n\nend', { preserveSingleNewline: false });
      expect(
        decisions(value).inlineWidgets.filter((widget) => widget.kind === 'softbreak'),
      ).toHaveLength(0);
    });
  it('joins quote, list and footnote continuation rows with exact newline source mapping', () => {
    const source =
      '> quote\n> continuation\n\n- list\n  continued\n\ntext[^n]\n\n[^n]: note\n    continuation\n\nend';
    const value = state(source, { preserveSingleNewline: false });
    const rows = decisions(value).blockWidgets.flatMap((widget) => widget.lines);
    const text = rows.map((row) => row.runs.map((run) => run.text).join(''));
    expect(text).toContain('quote continuation');
    expect(text).toContain('list continued');
    expect(text).toContain('note continuation');
    const joins = rows.flatMap((row) => row.runs).filter((run) => run.atomic && run.text === ' ');
    expect(joins).toHaveLength(3);
    expect(joins.every((run) => value.doc.sliceString(run.from, run.to) === '\n')).toBe(true);
  });
  it('can display HTML br literally in prose and tables while preserving actual Markdown hard breaks', () => {
    const value = state('a<br title="safe">b\n\n| A |\n| - |\n| x<br/>y |\n\none  \ntwo\n\nend', {
      renderHtmlBreaks: false,
    });
    const table = decisions(value).blockWidgets.find((widget) => widget.kind === 'table')!;
    expect(table.table!.rows[1]!.cells[0]!.runs.map((run) => run.text).join('')).toBe('x<br/>y');
    expect(decisions(value).inlineWidgets.filter((widget) => widget.kind === 'break')).toHaveLength(
      1,
    );
    expect(
      value.doc.sliceString(
        decisions(value).inlineWidgets.find((widget) => widget.kind === 'break')!.from,
      ),
    ).toContain('  \n');
  });
  it('updates directory display for literal br without changing canonical heading anchors', () => {
    const before = state('[TOC]\n\n# a<br>b\n\nend'),
      after = before.update({
        effects: setFormattingOptions.of({ renderHtmlBreaks: false }),
      }).state;
    expect(after.field(outlineState).index.entries).toEqual(
      before.field(outlineState).index.entries,
    );
    const directory = decisions(after).blockWidgets.find(
      (widget) => widget.kind === 'toc',
    )!.directory!;
    expect(directory.entries[0]!.text).toBe('a<br>b');
    expect(directory.entries[0]!.anchor).toBe(before.field(outlineState).index.entries[0]!.anchor);
  });
  it('indents only the first physical lines of ordinary root paragraphs', () => {
    const source = 'one\ncontinued\n\n# Heading\n\n> quote\n\n- list\n\n```js\ncode\n```\n\nend',
      value = state(source);
    expect(
      paragraphIndentPositions(value.doc, syntaxTree(value), [{ from: 0, to: value.doc.length }]),
    ).toEqual([0, source.lastIndexOf('end')]);
    expect(paragraphIndentPositions(value.doc, syntaxTree(value), [{ from: 0, to: 4 }])).toEqual([
      0,
    ]);
    expect(
      paragraphIndentPositions(
        value.doc,
        syntaxTree(value),
        [{ from: 0, to: value.doc.length }],
        value.doc.length - 1,
      ),
    ).toEqual([0]);
  });
  it('freezes changed presentation during composition, then reconciles it without another edit', () => {
    const before = state('one\ntwo<br>three\n\nend'),
      original = decisions(before);
    let value = before.update({ effects: setPreviewComposing.of(true) }).state;
    value = value.update({
      effects: setFormattingOptions.of({ preserveSingleNewline: false, renderHtmlBreaks: false }),
    }).state;
    expect(decisions(value)).toEqual(original);
    value = value.update({ effects: setPreviewComposing.of(false) }).state;
    expect(decisions(value).inlineWidgets.map((widget) => widget.kind)).toEqual(['softbreak']);
    const sourceMode = value.update({ effects: setSourceMode.of(true) }).state;
    expect(decisions(sourceMode).inlineWidgets).toHaveLength(0);
    expect(sourceMode.doc).toBe(before.doc);
  });
  it('provides paragraph wrapping changes directly before viewport calculation and maps them during composition', () => {
    const input = 'first\ncontinued\n\n> quote\n\nsecond\n\nend';
    const positions = (value: EditorState) => {
      const result: number[] = [];
      for (
        const cursor = value.field(previewState).paragraphIndentDecorations.iter();
        cursor.value;
        cursor.next()
      ) {
        expect(cursor.from).toBe(cursor.to);
        expect(cursor.value.spec.class).toBe('cm-md-paragraph-indent');
        result.push(cursor.from);
      }
      return result;
    };
    let value = state(input, { firstLineIndent: true });
    expect(positions(value)).toEqual([0, input.indexOf('second'), input.indexOf('end')]);
    value = value.update({ effects: setPreviewComposing.of(true) }).state;
    value = value.update({ changes: { from: 0, insert: '😀' } }).state;
    expect(positions(value)).toEqual([0, input.indexOf('second') + 2, input.indexOf('end') + 2]);
    value = value.update({ effects: setFormattingOptions.of({ firstLineIndent: false }) }).state;
    expect(positions(value)).toHaveLength(3);
    value = value.update({ effects: setPreviewComposing.of(false) }).state;
    expect(positions(value)).toEqual([]);
    value = value.update({ effects: setFormattingOptions.of({ firstLineIndent: true }) }).state;
    expect(positions(value)).toEqual([0, input.indexOf('second') + 2, input.indexOf('end') + 2]);
    value = value.update({ effects: setSourceMode.of(true) }).state;
    expect(positions(value)).toEqual([]);
    expect(value.doc.toString()).toBe('😀' + input);
  });
  it('ignores inherited, invalid and unchanged preference values', () => {
    expect(updateFormattingOptions(defaultFormattingOptions, { strict: true })).toBe(
      defaultFormattingOptions,
    );
    expect(
      updateFormattingOptions(defaultFormattingOptions, {
        strict: 'bad',
        __proto__: { firstLineIndent: true },
      } as never),
    ).toBe(defaultFormattingOptions);
  });
  it('matches fresh complete decisions across 300 seeded preference changes and edits', () => {
    const original =
      '#Title\n\n> a\n> b<br>c\n\n- one\n  two\n\ntext[^n]\n\n[^n]: note\n    continued\n\nend';
    let current = state(original),
      seed = 0xf04d;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed;
    };
    const keys = [
      'strict',
      'preserveSingleNewline',
      'renderHtmlBreaks',
      'firstLineIndent',
    ] as const;
    for (let step = 0; step < 300; step++) {
      const key = keys[random() % keys.length]!;
      current = current.update({
        effects: setFormattingOptions.of({ [key]: !current.facet(formattingOptions)[key] }),
      }).state;
      if (step % 3 === 0)
        current = current.update({
          changes: {
            from: random() % (current.doc.length + 1),
            insert: ['x', '\n', '#', '😀'][random() % 4]!,
          },
        }).state;
      const fresh = state(current.doc.toString(), current.facet(formattingOptions)).update({
        selection: current.selection,
      }).state;
      expect(decisions(current), `step ${step}`).toEqual(decisions(fresh));
      expect(headings(current), `headings ${step}`).toEqual(headings(fresh));
      const indentPositions = (value: EditorState) => {
        const positions: number[] = [];
        for (
          const cursor = value.field(previewState).paragraphIndentDecorations.iter();
          cursor.value;
          cursor.next()
        )
          positions.push(cursor.from);
        return positions;
      };
      expect(indentPositions(current), `indentation ${step}`).toEqual(indentPositions(fresh));
    }
  });
});
