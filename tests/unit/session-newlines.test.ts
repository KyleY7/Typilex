import { describe, it, expect } from 'vitest';
import { EditorState } from '@codemirror/state';
import { history, historyField, undo, redo, isolateHistory } from '@codemirror/commands';
import { parseLineEndings, serializeLineEndings } from '../../src/shared/eol';
import {
  newlineEntries,
  preserveNewlines,
  defaultEnding,
  setDefaultEnding,
  restoreNewlines,
} from '../../src/renderer/editor/newlines';
import { captureHistoryEndings, restoredEndings } from '../../src/renderer/editor/session-newlines';

describe('persisted history newline effects', () => {
  it('keeps an effect-only conversion reversible after restart, including the new line default', () => {
    const raw = 'a\r\nb\nc\rd';
    const { text, newlines } = parseLineEndings(raw);
    let state = EditorState.create({
      doc: text,
      extensions: [history(), preserveNewlines(newlines, 'CRLF')],
    });
    const bytes = () =>
      serializeLineEndings(state.doc.toString(), newlineEntries(state), state.field(defaultEnding));
    function restart() {
      const fields = { history: historyField };
      const data = JSON.parse(
        JSON.stringify({ state: state.toJSON(fields), endings: captureHistoryEndings(state) }),
      );
      state = EditorState.fromJSON(
        data.state,
        {
          extensions: [
            history(),
            preserveNewlines(newlineEntries(state), state.field(defaultEnding)),
            restoredEndings(data.endings),
          ],
        },
        fields,
      );
    }
    function step(command: typeof undo) {
      expect(
        command({
          state,
          dispatch: (tr) => {
            state = tr.state;
          },
        }),
      ).toBe(true);
    }
    state = state.update({
      effects: [
        setDefaultEnding.of('LF'),
        restoreNewlines.of(newlines.map(({ offset }) => ({ offset, ending: 'LF' }))),
      ],
      annotations: isolateHistory.of('full'),
    }).state;
    expect(bytes()).toBe(text);
    restart();
    step(undo);
    expect(bytes()).toBe(raw);
    expect(state.field(defaultEnding)).toBe('CRLF');
    restart();
    step(redo);
    expect(bytes()).toBe(text);
    expect(state.field(defaultEnding)).toBe('LF');
    restart();
    step(undo);
    expect(bytes()).toBe(raw);
    state = state.update({ changes: { from: text.length, insert: '\n' } }).state;
    expect(bytes()).toBe(raw + '\r\n');
  });
  it('preserves independent undo and redo branches across repeated serialization', () => {
    const raw = 'a\r\nb\nc\rd';
    const { text, newlines } = parseLineEndings(raw);
    let state = EditorState.create({
      doc: text,
      extensions: [history(), preserveNewlines(newlines, 'LF')],
    });
    function restart() {
      const fields = { history: historyField };
      const data = JSON.parse(
        JSON.stringify({ state: state.toJSON(fields), endings: captureHistoryEndings(state) }),
      );
      state = EditorState.fromJSON(
        data.state,
        {
          extensions: [
            history(),
            preserveNewlines(newlineEntries(state), 'LF'),
            restoredEndings(data.endings),
          ],
        },
        fields,
      );
    }
    function step(command: typeof undo) {
      expect(
        command({
          state,
          dispatch: (tr) => {
            state = tr.state;
          },
        }),
      ).toBe(true);
    }
    const bytes = () => serializeLineEndings(state.doc.toString(), newlineEntries(state), 'LF');
    state = state.update({
      changes: { from: 1, to: 2 },
      annotations: isolateHistory.of('full'),
    }).state;
    state = state.update({
      changes: { from: 4, to: 5 },
      annotations: isolateHistory.of('full'),
    }).state;
    expect(bytes()).toBe('ab\ncd');
    restart();
    step(undo);
    expect(bytes()).toBe('ab\nc\rd');
    restart();
    step(undo);
    expect(bytes()).toBe(raw);
    step(redo);
    step(redo);
    restart();
    step(undo);
    step(undo);
    expect(bytes()).toBe(raw);
  });
});
