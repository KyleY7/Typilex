import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView, ViewUpdate } from '@codemirror/view';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { livePreview } from '../../src/renderer/editor/live-preview/runtime';
import { outlineState } from '../../src/renderer/editor/outline-state';
import { outlineSidebarState } from '../../src/renderer/editor/heading-navigation';
import { OutlineModel } from '../../src/renderer/editor/outline-model';
import { outlineRows, activeOutlineAnchor } from '../../src/shared/outline-tree';
import type { OutlineHeading } from '../../src/shared/markdown/document-outline';

afterEach(() => vi.useRealTimers());
const heading = (level: number, anchor: string, from: number): OutlineHeading => ({
  level,
  anchor,
  text: anchor,
  from,
  to: from + 1,
});

describe('outline hierarchy and visible source position', () => {
  const headings = [
    heading(2, 'a', 0),
    heading(4, 'b', 10),
    heading(5, 'c', 20),
    heading(3, 'd', 30),
    heading(1, 'e', 40),
  ];
  it('handles skipped levels, nested collapse and flat mode without changing source metadata', () => {
    const original = structuredClone(headings);
    expect(
      outlineRows(headings, new Set(), false).map((row) => [
        row.anchor,
        row.depth,
        row.parentAnchor,
        row.hasChildren,
      ]),
    ).toEqual([
      ['a', 0, null, true],
      ['b', 1, 'a', true],
      ['c', 2, 'b', false],
      ['d', 1, 'a', false],
      ['e', 0, null, false],
    ]);
    expect(outlineRows(headings, new Set(['b']), false).map((row) => row.anchor)).toEqual([
      'a',
      'b',
      'd',
      'e',
    ]);
    expect(outlineRows(headings, new Set(['a', 'b']), false).map((row) => row.anchor)).toEqual([
      'a',
      'e',
    ]);
    expect(
      outlineRows(headings, new Set(['a']), true).map((row) => [row.anchor, row.depth]),
    ).toEqual(headings.map((item) => [item.anchor, 0]));
    expect(headings).toEqual(original);
  });
  it('selects the last heading before the viewport and a visible ancestor when collapsed', () => {
    expect(activeOutlineAnchor(headings, -1)).toBeNull();
    expect(activeOutlineAnchor(headings, 19)).toBe('b');
    expect(activeOutlineAnchor(headings, 20)).toBe('c');
    expect(activeOutlineAnchor(headings, 999)).toBe('e');
    expect(activeOutlineAnchor(outlineRows(headings, new Set(['a']), false), 25)).toBe('a');
    expect(activeOutlineAnchor([], 10)).toBeNull();
  });
});

// Unit-only View adapter: real CM state/transactions, deterministic geometry, no native IME claim.
function harness(source = '# First\n\ntext\n\n## Child\n\n# Last') {
  let state = EditorState.create({
    doc: source,
    extensions: [createMarkdownSupport(), livePreview()],
  });
  let revision = 0,
    documentId = 'one',
    position = 0,
    composing = false;
  const model = new OutlineModel(() => composing);
  const focus = vi.fn();
  const view = {
    get state() {
      return state;
    },
    composing: false,
    compositionStarted: false,
    documentTop: 0,
    contentHeight: 1000,
    scrollDOM: { getBoundingClientRect: () => ({ top: 0 }) },
    lineBlockAtHeight: () => ({ from: position }),
    focus,
    requestMeasure(request: { read(): unknown; write?(value: unknown): void }) {
      request.write?.(request.read());
    },
    dispatch(spec: TransactionSpec) {
      const before = state,
        transaction = state.update(spec);
      state = transaction.state;
      if (transaction.docChanged) revision++;
      model.observe(
        {
          view,
          state,
          startState: before,
          docChanged: transaction.docChanged,
          viewportChanged: false,
          geometryChanged: false,
        } as unknown as ViewUpdate,
        documentId,
        revision,
      );
    },
  } as unknown as EditorView;
  model.attach(view, documentId, revision);
  return {
    model,
    view,
    focus,
    state: () => state,
    revision: () => revision,
    composing(value: boolean) {
      composing = value;
    },
    scroll(value: number) {
      position = value;
      model.scrolled();
    },
    switchDocument(id: string, source: string) {
      documentId = id;
      revision = 0;
      state = EditorState.create({
        doc: source,
        extensions: [createMarkdownSupport(), livePreview()],
      });
      model.attach(view, id, revision);
    },
  };
}

describe('outline model lifecycle and editor invariants', () => {
  it('materializes headings only while visible and keeps refresh work outside input transactions', () => {
    vi.useFakeTimers();
    const h = harness(),
      getter = vi.spyOn(h.state().field(outlineState).index, 'headings', 'get');
    vi.advanceTimersByTime(1000);
    expect(getter).not.toHaveBeenCalled();
    h.model.setVisible(true);
    expect(h.state().field(outlineSidebarState)).toBe(true);
    expect(getter).not.toHaveBeenCalled();
    vi.advanceTimersByTime(120);
    expect(h.model.getSnapshot().headings.map((item) => item.text)).toEqual([
      'First',
      'Child',
      'Last',
    ]);
    expect(getter).toHaveBeenCalledTimes(1);
    h.model.setVisible(false);
    expect(h.state().field(outlineSidebarState)).toBe(false);
    vi.advanceTimersByTime(500);
    expect(getter).toHaveBeenCalledTimes(1);
    h.model.dispose();
  });
  it('rejects stale navigation, defers a composing summary, and jumps without modifying the document', () => {
    vi.useFakeTimers();
    const h = harness();
    h.model.setVisible(true);
    vi.advanceTimersByTime(120);
    const before = h.state().doc;
    expect(h.model.navigate('other', 0, 'child')).toBe(false);
    h.composing(true);
    expect(h.model.navigate('one', 0, 'child')).toBe(false);
    h.view.dispatch({ changes: { from: 0, to: 7, insert: '# New' } });
    expect(h.model.navigate('one', 0, 'child')).toBe(false);
    vi.advanceTimersByTime(240);
    expect(h.model.getSnapshot().revision).toBe(0);
    h.composing(false);
    vi.advanceTimersByTime(120);
    const source = h.state().doc;
    expect(h.model.getSnapshot().revision).toBe(1);
    expect(h.model.navigate('one', 1, 'child')).toBe(true);
    expect(h.state().doc).toBe(source);
    expect(h.state().selection.main.head).toBe(source.toString().indexOf('## Child'));
    expect(h.focus).toHaveBeenCalledOnce();
    expect(before).not.toBe(source);
    h.model.dispose();
  });
  it('updates activity from viewport position and retains per-document collapse plus the session flat preference', () => {
    vi.useFakeTimers();
    const h = harness();
    h.model.setVisible(true);
    vi.advanceTimersByTime(120);
    h.scroll(h.state().doc.toString().indexOf('## Child'));
    expect(h.model.getSnapshot().activeAnchor).toBe('child');
    expect(h.state().selection.main.head).toBe(0);
    h.model.toggleCollapsed('one', 'first');
    h.model.setFlat(true);
    h.switchDocument('two', '# Another');
    expect(h.model.getSnapshot().headings).toEqual([]);
    expect(h.model.navigate('one', 0, 'child')).toBe(false);
    vi.advanceTimersByTime(120);
    expect(h.model.getSnapshot().headings[0].text).toBe('Another');
    expect(h.model.getSnapshot().flat).toBe(true);
    h.switchDocument('one', '# First\n\n## Child');
    vi.advanceTimersByTime(120);
    expect(h.model.getSnapshot().collapsed).toEqual(['first']);
    h.model.setAllCollapsed('one', false);
    expect(h.model.getSnapshot().collapsed).toEqual([]);
    h.model.setAllCollapsed('one', true);
    h.switchDocument('two', '# Another');
    h.model.release('one');
    h.switchDocument('one', '# First\n\n## Child');
    vi.advanceTimersByTime(120);
    expect(h.model.getSnapshot().collapsed).toEqual([]);
    h.model.dispose();
  });
  it('cancels a pending summary on hiding or disposal', () => {
    vi.useFakeTimers();
    const h = harness(),
      listener = vi.fn();
    h.model.subscribe(listener);
    h.model.setVisible(true);
    h.model.setVisible(false);
    vi.advanceTimersByTime(500);
    expect(listener).not.toHaveBeenCalled();
    h.model.setVisible(true);
    h.model.dispose();
    vi.advanceTimersByTime(500);
    expect(listener).not.toHaveBeenCalled();
  });
});
