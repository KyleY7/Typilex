import { StateEffect, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

interface LayoutAnchor {
  doc: Text;
  position: number;
  kind: 'text' | 'block';
  offset: number;
  scrollTop: number;
}
export const setLayoutAnchor = StateEffect.define<LayoutAnchor>();
/** Capture in the control event, before dispatch changes the visible layout or grammar. */
export function captureLayoutAnchor(view: EditorView): StateEffect<LayoutAnchor>[] {
  const scrollTop = view.scrollDOM.scrollTop;
  if (!scrollTop || view.composing || view.compositionStarted) return [];
  const rect = view.scrollDOM.getBoundingClientRect(),
    content = view.contentDOM.getBoundingClientRect();
  const top = rect.top + view.scrollDOM.clientTop;
  const position = view.posAtCoords({
    x: Math.max(rect.left + view.scrollDOM.clientLeft + 1, content.left + 1),
    y: top + Math.min(4, view.scrollDOM.clientHeight / 2),
  });
  const coordinates = position === null ? null : view.coordsAtPos(position, 1);
  if (position !== null && coordinates)
    return [
      setLayoutAnchor.of({
        doc: view.state.doc,
        position,
        kind: 'text',
        offset: coordinates.top - top,
        scrollTop,
      }),
    ];
  const block = view.lineBlockAtHeight(Math.max(0, top - view.documentTop));
  return [
    setLayoutAnchor.of({
      doc: view.state.doc,
      position: block.from,
      kind: 'block',
      offset: block.top + view.documentTop - top,
      scrollTop,
    }),
  ];
}
