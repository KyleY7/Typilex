import { describe, expect, it } from 'vitest';
import { EditorState, EditorSelection } from '@codemirror/state';
import { history, undo, redo } from '@codemirror/commands';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import {
  automaticPairs,
  pairedInputTransaction,
  deleteEmptyPairTransaction,
  enterPairedBlockTransaction,
} from '../../src/renderer/editor/input-pairs';
import { CompletionContext } from '@codemirror/autocomplete';
import { fenceLanguageCompletion } from '../../src/renderer/editor/code-editing';
import { inputOptions, setInputOptions } from '../../src/renderer/editor/input-options';

function create(
  doc = '',
  ranges: Array<[number, number]> = [[doc.length, doc.length]],
  readOnly = false,
) {
  return EditorState.create({
    doc,
    selection: EditorSelection.create(ranges.map(([a, h]) => EditorSelection.range(a, h))),
    extensions: [
      createMarkdownSupport({ addKeymap: false }),
      inputOptions,
      automaticPairs,
      history(),
      EditorState.allowMultipleSelections.of(true),
      EditorState.readOnly.of(readOnly),
    ],
  });
}
function type(state: EditorState, text: string) {
  const spec = pairedInputTransaction(state, text);
  return state.update(spec || state.replaceSelection(text)).state;
}
describe('source-only automatic pairs', () => {
  it.each([
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
    ['"', '"'],
    ["'", "'"],
    ['*', '*'],
    ['_', '_'],
    ['~', '~'],
    ['`', '`'],
    ['$', '$'],
  ])('pairs %s and skips only its generated closer', (open, close) => {
    let state = type(create(), open);
    expect(state.doc.toString()).toBe(open + close);
    expect(state.selection.main.head).toBe(open.length);
    state = type(state, '中');
    expect(state.doc.toString()).toBe(open + '中' + close);
    const next = type(state, close);
    expect(next.doc).toBe(state.doc);
    expect(next.selection.main.head).toBe(next.doc.length);
  });
  it.each(['*', '_', '~', '`', '$'])(
    'promotes empty %s pairs and skips each closing character independently',
    (marker) => {
      let state = type(type(create(), marker), marker);
      expect(state.doc.toString()).toBe(marker.repeat(4));
      expect(state.selection.main.head).toBe(2);
      state = type(state, 'x');
      state = type(state, marker);
      expect(state.selection.main.head).toBe(4);
      expect(state.doc.toString()).toBe(marker.repeat(2) + 'x' + marker.repeat(2));
      state = type(state, marker);
      expect(state.selection.main.head).toBe(5);
    },
  );
  it('never skips an existing untracked closing character', () => {
    const state = type(create(')', [[0, 0]]), ')');
    expect(state.doc.toString()).toBe('))');
  });
  it.each(['`', '~'])('promotes an empty %s pair to a balanced three-line fence', (marker) => {
    const state = type(type(type(create(), marker), marker), marker);
    expect(state.doc.toString()).toBe(marker.repeat(3) + '\n\n' + marker.repeat(3));
    expect(state.selection.main.head).toBe(3);
  });
  it.each([
    ['> ', '> '],
    ['- ', '  '],
    ['3. ', '   '],
  ])('preserves the continuation prefix for %s fences', (prefix, continuation) => {
    const state = type(type(type(create(prefix), '`'), '`'), '`');
    expect(state.doc.toString()).toBe(
      prefix + '```\n' + continuation + '\n' + continuation + '```',
    );
    expect(state.selection.main.head).toBe(prefix.length + 3);
  });
  it('leaves triple inline code symmetric inside a prose line', () => {
    const state = type(type(type(create('before '), '`'), '`'), '`');
    expect(state.doc.toString()).toBe('before ``````');
    expect(state.selection.main.head).toBe(10);
  });
  it('keeps language completion available and enters the existing empty body without editing source', () => {
    let state = type(type(type(create(), '`'), '`'), '`');
    state = state.update(state.replaceSelection('py')).state;
    expect(
      fenceLanguageCompletion(
        new CompletionContext(state, state.selection.main.head, true),
      )?.options.some((option) => option.displayLabel === 'Python'),
    ).toBe(true);
    const before = state.doc,
      spec = enterPairedBlockTransaction(state);
    expect(spec).not.toBe(false);
    state = state.update(spec || {}).state;
    expect(state.doc).toBe(before);
    expect(state.selection.main.head).toBe(6);
    state = type(state, 'body');
    state = state.update({ selection: { anchor: 5 } }).state;
    expect(enterPairedBlockTransaction(state)).toBe(false);
  });
  it('wraps a reversed UTF-16 selection and preserves its direction', () => {
    const state = type(create('甲😀乙', [[4, 1]]), '*');
    expect(state.doc.toString()).toBe('甲*😀乙*');
    expect([state.selection.main.anchor, state.selection.main.head]).toEqual([5, 2]);
  });
  it('maps every selection and pair across a multi-cursor edit', () => {
    let state = type(
      create('a b', [
        [1, 1],
        [3, 3],
      ]),
      '(',
    );
    expect(state.doc.toString()).toBe('a() b()');
    expect(state.selection.ranges.map((r) => r.head)).toEqual([2, 6]);
    state = type(state, 'x');
    expect(state.doc.toString()).toBe('a(x) b(x)');
    state = type(state, ')');
    expect(state.doc.toString()).toBe('a(x) b(x)');
    expect(state.selection.ranges.map((r) => r.head)).toEqual([4, 9]);
  });
  it('maps pairs through unrelated edits and discards replaced delimiters', () => {
    let state = type(create(), '(');
    state = state.update({ changes: { from: 0, insert: '😀 ' } }).state;
    expect(state.field(automaticPairs)[0]?.from).toBe(3);
    state = state.update({ changes: { from: 4, to: 5, insert: ']' } }).state;
    expect(state.field(automaticPairs)).toEqual([]);
  });
  it('falls back to literal multi-cursor typing when promoting a pair would consume another cursor', () => {
    let state = type(type(create(), '*'), '*');
    state = state.update({
      selection: EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(3)]),
    }).state;
    expect(pairedInputTransaction(state, '*')).toBe(false);
    const next = type(state, '*');
    expect(next.doc.toString()).toBe('******');
    expect(next.selection.ranges.map((range) => range.head)).toEqual([3, 5]);
  });
  it('deletes an empty pair as one undo step and redo restores the same source', () => {
    let state = type(create(), '(');
    const spec = deleteEmptyPairTransaction(state);
    expect(spec).not.toBe(false);
    state = state.update(spec || {}).state;
    expect(state.doc.length).toBe(0);
    expect(
      undo({
        state,
        dispatch: (tr) => {
          state = tr.state;
        },
      }),
    ).toBe(true);
    expect(state.doc.toString()).toBe('()');
    expect(
      redo({
        state,
        dispatch: (tr) => {
          state = tr.state;
        },
      }),
    ).toBe(true);
    expect(state.doc.length).toBe(0);
  });
  it.each(['word', '中文', 'x_', '\\'])('does not add a quote after %s', (prefix) => {
    expect(pairedInputTransaction(create(prefix), "'")).toBe(false);
  });
  it.each([
    '`code|`',
    '```js\ntext|\n```',
    '    text|',
    '$x|$',
    '$$\nx|\n$$',
    '---\na: x|\n---',
    '<div a="x|">',
    '[id]: https://x.test/|',
  ])('does not insert Markdown pairs in protected context %s', (sample) => {
    const position = sample.indexOf('|'),
      source = sample.replace('|', '');
    expect(pairedInputTransaction(create(source, [[position, position]]), '*')).toBe(false);
  });
  it('honors separate toggles, readonly and multi-character input without rewriting source', () => {
    let state = create();
    state = state.update({ effects: setInputOptions.of({ bracketPairs: false }) }).state;
    expect(pairedInputTransaction(state, '(')).toBe(false);
    expect(pairedInputTransaction(state, '*')).not.toBe(false);
    state = state.update({ effects: setInputOptions.of({ markdownPairs: false }) }).state;
    expect(pairedInputTransaction(state, '*')).toBe(false);
    expect(pairedInputTransaction(create('', [[0, 0]], true), '(')).toBe(false);
    expect(pairedInputTransaction(create(), '**paste**')).toBe(false);
  });
  it('bounds tracking while retaining every source character', () => {
    let state = create();
    for (let i = 0; i < 300; i++) {
      state = type(state, '(');
      state = state.update({ selection: { anchor: state.doc.length } }).state;
    }
    expect(state.field(automaticPairs)).toHaveLength(256);
    expect(state.doc.toString()).toBe('()'.repeat(300));
  });
});
