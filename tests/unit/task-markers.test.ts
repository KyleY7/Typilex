import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { toggleTaskTransaction } from '../../src/renderer/editor/task-markers';
import {
  livePreview,
  previewState,
  setPreviewComposing,
  reconcilePreview,
} from '../../src/renderer/editor/live-preview/runtime';
import { parseLineEndings } from '../../src/shared/eol';
import { newlineEntries, preserveNewlines } from '../../src/renderer/editor/newlines';

function stateFor(source: string, anchor = source.length) {
  return EditorState.create({
    doc: source,
    selection: { anchor },
    extensions: [
      createMarkdownSupport(),
      history(),
      livePreview(),
      EditorState.allowMultipleSelections.of(true),
    ],
  });
}
function tasks(state: EditorState) {
  return state
    .field(previewState)
    .decisions.blockWidgets.flatMap((block) =>
      block.lines.filter((line) => line.task).map((line) => ({ block, line, task: line.task! })),
    );
}

describe('task marker source transactions and preview mapping', () => {
  it.each([
    ['- [ ] plain', false],
    ['- [x] done', true],
    ['- [X] upper', true],
    ['3. [ ] numbered', false],
    ['> - [x] quoted', true],
    ['- parent\n  - [ ] nested', false],
    ['- [ ] **中文😀**', false],
  ])('changes exactly the middle character in %j', (prefix, checked) => {
    const source = prefix + '\n\nend';
    const state = stateFor(source);
    const from = source.indexOf('[');
    const spec = toggleTaskTransaction(state, from, checked);
    expect(spec).toBeDefined();
    const next = state.update(spec!).state;
    expect(next.doc.toString()).toBe(
      source.slice(0, from + 1) + (checked ? ' ' : 'x') + source.slice(from + 2),
    );
    expect(next.selection.eq(state.selection)).toBe(true);
    const changes: number[][] = [];
    state.update(spec!).changes.iterChangedRanges((a, b, c, d) => changes.push([a, b, c, d]));
    expect(changes).toEqual([[from + 1, from + 2, from + 1, from + 2]]);
    let restored = next;
    expect(
      undo({
        state: restored,
        dispatch: (transaction) => {
          restored = transaction.state;
        },
      }),
    ).toBe(true);
    expect(restored.doc.toString()).toBe(source);
  });

  it.each([
    '[ ] paragraph',
    '- [ ]missing-space',
    '- \\[ ] escaped',
    '- `[ ] code`',
    '```\n- [ ] code\n```',
    '    - [ ] code',
    '| A | B |\n| - | - |\n| [ ] literal | x |',
  ])('rejects a textual imitation outside a real TaskMarker: %j', (source) => {
    const state = stateFor(source);
    expect(toggleTaskTransaction(state, source.indexOf('['))).toBeUndefined();
    expect(tasks(state)).toEqual([]);
  });

  it('rejects stale checked state, invalid positions, changed markers and read-only state', () => {
    const state = stateFor('- [ ] task\n\nend');
    expect(toggleTaskTransaction(state, 2, true)).toBeUndefined();
    for (const position of [-1, 2.5, state.doc.length, Number.NaN])
      expect(toggleTaskTransaction(state, position)).toBeUndefined();
    const readonly = EditorState.create({
      doc: state.doc,
      extensions: [createMarkdownSupport(), EditorState.readOnly.of(true)],
    });
    expect(toggleTaskTransaction(readonly, 2)).toBeUndefined();
    const changed = state.update({ changes: { from: 3, to: 4, insert: '?' } }).state;
    expect(toggleTaskTransaction(changed, 2)).toBeUndefined();
  });

  it('preserves reverse and secondary selections, including one inside a changed marker', () => {
    const source = '- [ ] first\n- [x] second\n\nend';
    const original = stateFor(source).update({
      selection: EditorSelection.create(
        [EditorSelection.range(4, 3), EditorSelection.range(source.length, source.length - 2)],
        1,
      ),
    }).state;
    const next = original.update(toggleTaskTransaction(original, 2)!).state;
    expect(next.selection.eq(original.selection)).toBe(true);
  });

  it('hides marker and spacing only in inactive preview and retains nested and numbered semantics', () => {
    const source = '- [ ] **first😀**\n  - [X] nested\n\n3. [x] number\n\nend';
    const state = stateFor(source);
    expect(
      tasks(state).map(({ line, task }) => [
        line.marker,
        task.checked,
        line.runs.map((run) => run.text).join(''),
      ]),
    ).toEqual([
      ['-', false, 'first😀'],
      ['-', true, 'nested'],
      ['3.', true, 'number'],
    ]);
    for (const { task } of tasks(state))
      expect(state.doc.sliceString(task.from, task.to)).toMatch(/^\[[ xX]\]$/);
    expect(tasks(stateFor(source, 3)).map(({ task }) => task.from)).toEqual([
      source.indexOf('[x]'),
    ]);
  });

  it('changes widget identity when only the checked character changes, and reuses it after external relocation', () => {
    const source = '- [ ] task\n\nend';
    const state = stateFor(source);
    const next = state.update(toggleTaskTransaction(state, 2)!).state;
    expect(tasks(next)[0]!.block.key).not.toBe(tasks(state)[0]!.block.key);
    const moved = next.update({
      changes: { from: 0, insert: 'before\n\n' },
      selection: { anchor: source.length + 8 },
    }).state;
    expect(tasks(moved)[0]!.block.key).toBe(tasks(next)[0]!.block.key);
    expect(tasks(moved)[0]!.task.from).toBe(10);
    expect(tasks(moved)[0]!.task.checked).toBe(true);
  });

  it('maps frozen task ranges through an internal edit and reconciles new semantics afterward', () => {
    const source = '- [ ] task\n\nend';
    const state = stateFor(source).update({ effects: setPreviewComposing.of(true) }).state;
    const frozen = state.update({ changes: { from: 3, to: 4, insert: 'xx' } }).state;
    expect(frozen.field(previewState).composing).toBe(true);
    expect(tasks(frozen)[0]!.task).toEqual({ from: 2, to: 6, checked: false });
    expect(toggleTaskTransaction(frozen, 2, false)).toBeUndefined();
    const next = frozen.update({
      effects: [setPreviewComposing.of(false), reconcilePreview.of(undefined)],
    }).state;
    expect(tasks(next)).toEqual([]);
  });

  it('preserves mixed EOL metadata and separates two checkbox actions in undo history', () => {
    const parsed = parseLineEndings('- [ ] first\r\n- [X] second\r\n\r\nend\n');
    let state = EditorState.create({
      doc: parsed.text,
      selection: { anchor: parsed.text.length },
      extensions: [
        createMarkdownSupport(),
        history(),
        livePreview(),
        preserveNewlines(parsed.newlines, 'CRLF'),
      ],
    });
    state = state.update(toggleTaskTransaction(state, 2)!).state;
    state = state.update(toggleTaskTransaction(state, parsed.text.indexOf('[X]'))!).state;
    expect(newlineEntries(state)).toEqual(parsed.newlines);
    undo({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    });
    expect(state.doc.toString()).toBe(parsed.text.replace('[ ]', '[x]'));
    undo({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
      },
    });
    expect(state.doc.toString()).toBe(parsed.text);
    expect(newlineEntries(state)).toEqual(parsed.newlines);
  });
});
