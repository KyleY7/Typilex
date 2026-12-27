import { describe, expect, it, vi } from 'vitest';
import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state';
import type { ViewUpdate } from '@codemirror/view';
import { flushKeyboardGeometry } from '../../src/renderer/editor/live-preview/keyboard-geometry';

function update(spec: TransactionSpec) {
  const state = EditorState.create({ doc: 'alpha beta', selection: EditorSelection.cursor(4) });
  const transaction = state.update(spec);
  const view = {
    hasFocus: true,
    inView: true,
    compositionStarted: false,
    composing: false,
    lineBlockAtHeight: vi.fn(),
  };
  return {
    view,
    update: {
      view,
      state: transaction.state,
      startState: state,
      transactions: [transaction],
      docChanged: transaction.docChanged,
      selectionSet: !!transaction.selection,
    } as unknown as ViewUpdate,
  };
}

describe('ordinary keyboard geometry synchronization', () => {
  it('prepares the resulting cursor for typing, deletion and keyboard selection', () => {
    for (const spec of [
      { changes: { from: 4, insert: 'x' }, userEvent: 'input.type' },
      { changes: { from: 3, to: 4 }, userEvent: 'delete.backward' },
      { selection: EditorSelection.cursor(3, -1), userEvent: 'select' },
    ]) {
      const target = update(spec);
      flushKeyboardGeometry(target.update, false);
      expect(target.view.lineBlockAtHeight).toHaveBeenCalledExactlyOnceWith(0);
    }
  });

  it('never reads geometry during either native or preview composition', () => {
    for (const property of ['compositionStarted', 'composing', 'preview'] as const) {
      const target = update({
        changes: { from: 4, insert: '中' },
        userEvent: 'input.type.compose',
      });
      if (property !== 'preview') target.view[property] = true;
      flushKeyboardGeometry(target.update, property === 'preview');
      expect(target.view.lineBlockAtHeight).not.toHaveBeenCalled();
    }
  });

  it('leaves pointer, paste, history, program and no-op transactions scheduled by CM', () => {
    for (const spec of [
      { selection: { anchor: 3 }, userEvent: 'select.pointer' },
      { changes: { from: 4, insert: 'x' }, userEvent: 'input.paste' },
      { changes: { from: 4, insert: 'x' }, userEvent: 'undo' },
      { changes: { from: 4, insert: 'x' } },
      { userEvent: 'select' },
    ]) {
      const target = update(spec);
      flushKeyboardGeometry(target.update, false);
      expect(target.view.lineBlockAtHeight).not.toHaveBeenCalled();
    }
    const target = update({});
    flushKeyboardGeometry({ ...target.update, transactions: [] } as unknown as ViewUpdate, false);
    expect(target.view.lineBlockAtHeight).not.toHaveBeenCalled();
  });

  it('does not force layout of background or offscreen editors', () => {
    for (const property of ['hasFocus', 'inView'] as const) {
      const target = update({ changes: { from: 4, insert: 'x' }, userEvent: 'input.type' });
      target.view[property] = false;
      flushKeyboardGeometry(target.update, false);
      expect(target.view.lineBlockAtHeight).not.toHaveBeenCalled();
    }
  });
});
