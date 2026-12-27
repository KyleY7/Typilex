import type { Text } from '@codemirror/state';
import type { Tree } from '@lezer/common';
import type { TableAlignment } from '../tables';
import type { ReferenceIndex } from '../../../shared/markdown/references';
import type { FootnoteIndex } from '../../../shared/markdown/footnotes';
import type { DocumentOutline, DirectoryEntry } from '../../../shared/markdown/document-outline';
import type { MetadataSummary } from '../../../shared/markdown/metadata';
import type { CalloutType } from '../../../shared/markdown/callouts';
import type { SmartPunctuationMode } from '../../../shared/markdown/smart-punctuation';
import type { FormattingOptions } from '../../../shared/markdown/formatting-options';

import type {
  SourceRange,
  InlineStyle,
  HiddenRange,
  StyleMark,
  InlineTextDecision,
} from '../../../shared/markdown/inline-types';
export type {
  SourceRange,
  InlineStyle,
  HiddenRange,
  StyleMark,
  InlineTextDecision,
} from '../../../shared/markdown/inline-types';

/** A rendered run maps every visible UTF-16 character back to its original source. */
export interface PreviewRun extends SourceRange {
  text: string;
  styles: InlineStyle[];
  href?: string;
  title?: string;
  reference?: string;
  footnote?: string;
  math?: string;
  image?: InlineTextDecision['image'];
  /** An entity or controlled line break maps to either source boundary. */
  atomic?: boolean;
}

export interface PreviewLine extends SourceRange {
  runs: PreviewRun[];
  marker?: string;
  displayMarker?: string;
  depth: number;
  kind?: 'paragraph' | 'heading' | 'quote' | 'hr';
  headingLevel?: number;
  quoteDepth?: number;
  task?: SourceRange & { checked: boolean };
}

export interface BlockWidgetDecision extends SourceRange {
  kind:
    | 'heading'
    | 'quote'
    | 'list-item'
    | 'hr'
    | 'table'
    | 'footnote'
    | 'metadata'
    | 'toc'
    | 'math'
    | 'diagram';
  key: string;
  level?: number;
  lines: PreviewLine[];
  callout?: { type: CalloutType; header: boolean; gap?: boolean };
  metadata?: MetadataSummary;
  directory?: { entries: readonly DirectoryEntry[]; complete: boolean };
  math?: { tex: string; offset: number };
  diagram?: { code: string; offset: number; editOffset: number };
  footnote?: {
    label: string;
    sourceLabel: string;
    number?: number;
    references: number;
    header: boolean;
  };
  table?: {
    alignments: TableAlignment[];
    depth: number;
    quoteDepth: number;
    markers: string[];
    rows: Array<
      SourceRange & {
        header: boolean;
        cells: Array<SourceRange & { column: number; missing: boolean; runs: PreviewRun[] }>;
      }
    >;
  };
}

export interface RenderDecisions {
  hiddenRanges: HiddenRange[];
  styleMarks: StyleMark[];
  blockWidgets: BlockWidgetDecision[];
  inlineWidgets: InlineTextDecision[];
}

export interface RenderConfig {
  listNumbers?: import('../../../shared/markdown/list-numbering').ListNumberIndex;
  formatting?: Readonly<FormattingOptions>;
  calloutsEnabled?: boolean;
  typography?: SmartPunctuationMode;
  diagramsEnabled?: boolean;
  sourceMode: boolean;
  references?: ReferenceIndex;
  footnotes?: FootnoteIndex;
  outline?: DocumentOutline;
  /** An unknown/unparsed suffix always stays as source. */
  parsedTo?: number;
  /** Default true: focused structural blocks reveal all of their source. */
  revealFocusedBlocks?: boolean;
  /** Incremental callers can evaluate complete affected units without rescanning others. */
  scanRanges?: readonly SourceRange[];
}

export interface DecisionDocument {
  doc: Text;
  tree: Tree;
}
