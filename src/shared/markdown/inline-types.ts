export interface SourceRange {
  from: number;
  to: number;
}
export type InlineStyle =
  | 'strong'
  | 'emphasis'
  | 'code'
  | 'strike'
  | 'link'
  | 'highlight'
  | 'subscript'
  | 'superscript'
  | 'underline'
  | 'keyboard'
  | 'comment';
export interface HiddenRange extends SourceRange {
  kind: string;
}
export interface StyleMark extends SourceRange {
  style: InlineStyle;
  href?: string;
  title?: string;
  reference?: string;
}
export interface InlineNodeSemantics {
  hidden: HiddenRange[];
  mark: StyleMark;
}
export interface InlineTextDecision extends SourceRange {
  kind:
    | 'entity'
    | 'break'
    | 'softbreak'
    | 'code-space'
    | 'footnote'
    | 'math'
    | 'emoji'
    | 'typography'
    | 'image';
  image?: { source: string; title?: string; reference?: string; width?: number };
  text: string;
  label?: string;
  sourceLabel?: string;
  /** Exact local source and display identity, independent of its current offset. */
  key: string;
}
export interface InlineProjection {
  hiddenRanges: HiddenRange[];
  styleMarks: StyleMark[];
  inlineWidgets: InlineTextDecision[];
}
