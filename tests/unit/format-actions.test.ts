import { it, expect } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { formatTransaction } from '../../src/renderer/editor/format-actions';
it('toggles multiple independent ranges and nested italic without deleting bold', () => {
  let state = EditorState.create({
    doc: 'one two',
    selection: EditorSelection.create([EditorSelection.range(0, 3), EditorSelection.range(7, 4)]),
    extensions: [EditorState.allowMultipleSelections.of(true)],
  });
  for (const [action, expected] of [
    ['format.bold', '**one** **two**'],
    ['format.italic', '***one*** ***two***'],
    ['format.italic', '**one** **two**'],
    ['format.bold', 'one two'],
  ] as const) {
    state = state.update(formatTransaction(state, action)!).state;
    expect(state.doc.toString()).toBe(expected);
  }
});
