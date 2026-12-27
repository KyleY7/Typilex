import { describe, expect, it } from 'vitest';
import { EditorState, EditorSelection } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { inputOptions, setInputOptions } from '../../src/renderer/editor/input-options';
import { continueMarkdown, indentListTransaction } from '../../src/renderer/editor/list-assist';

function create(sample: string, ranges?: Array<[number, number]>, unit = '  ') {
  const at = sample.indexOf('|'),
    source = sample.replace('|', '');
  return EditorState.create({
    doc: source,
    selection: EditorSelection.create(
      (ranges ?? [[at < 0 ? source.length : at, at < 0 ? source.length : at]]).map(([a, h]) =>
        EditorSelection.range(a, h),
      ),
    ),
    extensions: [
      createMarkdownSupport({ addKeymap: false }),
      inputOptions,
      history(),
      indentUnit.of(unit),
      EditorState.allowMultipleSelections.of(true),
    ],
  });
}
function enter(state: EditorState) {
  let next = state;
  const handled = continueMarkdown({
    state,
    dispatch: (tr) => {
      next = tr.state;
    },
  });
  return { next, handled };
}
describe('guardable public Markdown continuation', () => {
  it.each([
    ['- item|', '- item\n- '],
    ['* item|', '* item\n* '],
    ['3. item|', '3. item\n4. '],
    ['- [x] done|', '- [x] done\n- [ ] '],
    ['> quoted|', '> quoted\n> '],
    ['- first\n- |', '- first\n'],
    ['- parent\n  - |', '- parent\n- '],
  ])('continues or exits %s', (sample, expected) => {
    const { next, handled } = enter(create(sample));
    expect(handled).toBe(true);
    expect(next.doc.toString()).toBe(expected);
  });
  it('continues every cursor in one transaction', () => {
    const initial = create('- a\n- b', [
        [3, 3],
        [7, 7],
      ]),
      { next, handled } = enter(initial);
    expect(handled).toBe(true);
    expect(next.doc.toString()).toBe('- a\n- \n- b\n- ');
  });
  it('delegates code and ordinary prose', () => {
    for (const sample of ['plain|', '```js\ntext|\n```'])
      expect(enter(create(sample)).handled).toBe(false);
  });
});
describe('whole-item list indentation', () => {
  it('moves continuation lines and children together and restores them in one undo', () => {
    const source = '- outer\n  continuation\n  - child\n- sibling';
    let state = create(source, [[4, 4]]);
    const spec = indentListTransaction(state, true);
    expect(spec).not.toBe(false);
    state = state.update(spec || {}).state;
    expect(state.doc.toString()).toBe('  - outer\n    continuation\n    - child\n- sibling');
    expect(state.selection.main.head).toBe(6);
    expect(
      undo({
        state,
        dispatch: (tr) => {
          state = tr.state;
        },
      }),
    ).toBe(true);
    expect(state.doc.toString()).toBe(source);
  });
  it('outdents a nested item without changing its parent and sibling', () => {
    const state = create('- parent\n  - child|\n- sibling'),
      spec = indentListTransaction(state, false);
    expect(spec).not.toBe(false);
    expect(state.update(spec || {}).newDoc.toString()).toBe('- parent\n- child\n- sibling');
  });
  it('retains quote prefixes while indenting quoted list children', () => {
    const initial = create('> - parent|\n>   - child\n> - sibling'),
      spec = indentListTransaction(initial, true);
    expect(initial.update(spec || {}).newDoc.toString()).toBe(
      '>   - parent\n>     - child\n> - sibling',
    );
  });
  it('deduplicates parent and child lines across multiple cursors', () => {
    const initial = create('- parent\n  - child\n- sibling', [
        [4, 4],
        [14, 14],
      ]),
      spec = indentListTransaction(initial, true);
    expect(initial.update(spec || {}).newDoc.toString()).toBe('  - parent\n    - child\n- sibling');
  });
  it('uses the configured indentation unit', () => {
    const initial = create('- item|', undefined, '    '),
      spec = indentListTransaction(initial, true);
    expect(initial.update(spec || {}).newDoc.toString()).toBe('    - item');
  });
  it('consumes root outdent without editing and delegates other contexts', () => {
    expect(indentListTransaction(create('- item|'), false)).toEqual({});
    for (const source of [
      'ordinary|',
      '```md\n- literal|\n```',
      '| A | B |\n| - | - |\n| x| | y |',
    ])
      expect(indentListTransaction(create(source), true)).toBe(false);
  });
  it('honors disabled and readonly state', () => {
    const state = create('- item|');
    expect(
      indentListTransaction(
        state.update({ effects: setInputOptions.of({ listAssist: false }) }).state,
        true,
      ),
    ).toBe(false);
    const readonly = EditorState.create({
      doc: '- item',
      selection: { anchor: 6 },
      extensions: [createMarkdownSupport(), inputOptions, EditorState.readOnly.of(true)],
    });
    expect(indentListTransaction(readonly, true)).toBe(false);
  });
});
