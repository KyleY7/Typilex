import { describe, expect, it } from 'vitest';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { CompletionContext } from '@codemirror/autocomplete';
import { completionScope, guardedCompletion } from '../../src/renderer/editor/completion-guard';
const create = () =>
  EditorState.create({ doc: ':smi', selection: { anchor: 4 }, extensions: [completionScope] });
function setup() {
  let state = create(),
    blocked = false,
    dispatches = 0;
  const view = {
    get state() {
      return state;
    },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
      dispatches++;
    },
  } as EditorView;
  const complete = guardedCompletion(
    () => ({ from: 0, options: [{ label: ':smile:' }] }),
    () => blocked,
  );
  const result = complete(new CompletionContext(state, 4, false, view))!;
  const option = result.options[0]!;
  const apply = () => {
    if (typeof option.apply !== 'function') throw new Error('Expected guarded apply');
    option.apply(view, option, 0, 4);
  };
  return {
    view,
    apply,
    complete,
    block: () => {
      blocked = true;
    },
    replace: (next: EditorState) => {
      state = next;
    },
    get state() {
      return state;
    },
    get dispatches() {
      return dispatches;
    },
  };
}
describe('completion acceptance guards', () => {
  it('accepts a current suggestion as one source transaction', () => {
    const test = setup();
    test.apply();
    expect(test.state.doc.toString()).toBe(':smile:');
    expect(test.dispatches).toBe(1);
  });
  it('does not accept a previously opened suggestion after composition becomes blocked', () => {
    const test = setup();
    test.block();
    test.apply();
    expect(test.dispatches).toBe(0);
    expect(test.complete(new CompletionContext(test.state, 4, false, test.view))).toBeNull();
  });
  it('does not apply old controls to another document even with identical text', () => {
    const test = setup();
    test.replace(create());
    test.apply();
    expect(test.dispatches).toBe(0);
  });
  it('rejects a stale source prefix after editing', () => {
    const test = setup();
    test.replace(test.state.update({ changes: { from: 1, to: 4, insert: 'joy' } }).state);
    test.apply();
    expect(test.dispatches).toBe(0);
  });
});
