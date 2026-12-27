import type { NewlineEntry, OpenedDocument } from './contracts';
import type { FormattingOptions } from './markdown/formatting-options';
import type { GenerationOptions } from './markdown/generation-options';
import type { SyntaxOptions } from './markdown/syntax-options';
import type { SmartPunctuationMode } from './markdown/smart-punctuation';

export interface DocumentOptions {
  sourceMode: boolean;
  engine: 'katex' | 'mathjax';
  numbering: boolean;
  formatting: FormattingOptions;
  generation: GenerationOptions;
  syntax: SyntaxOptions;
  input: {
    emojiAutomatic: boolean;
    bracketPairs: boolean;
    markdownPairs: boolean;
    listAssist: boolean;
    smartPunctuation: SmartPunctuationMode;
  };
}

export interface RevisionKey {
  id: string;
  ownershipEpoch: number;
  revision: number;
}

export interface EditorSnapshot extends RevisionKey {
  defaultLineEnding?: import('./contracts').LineEnding;
  text: string;
  newlines: NewlineEntry[];
  selection: { main: number; ranges: { anchor: number; head: number }[] };
  history: { done: unknown[]; undone: unknown[] };
  historyEndings?: {
    undo: Record<number, NewlineEntry[]>;
    redo: Record<number, NewlineEntry[]>;
    defaults?: {
      undo: Record<number, import('./contracts').LineEnding>;
      redo: Record<number, import('./contracts').LineEnding>;
    };
  };
  options: DocumentOptions;
  scroll: { anchor: number; offset: number; left: number };
}

export interface RecoveryItem extends RevisionKey {
  name: string;
  path: string | null;
  digest: string;
  updatedAt: number;
}
export interface RecoveryList {
  items: RecoveryItem[];
  damaged: number;
}
export type RecoveryChoice = Pick<RecoveryItem, 'id' | 'digest'>;
export interface RecoveryPreview {
  text: string;
  diskText?: string;
  disk: 'original' | 'changed' | 'missing' | 'untitled';
}
export interface RecoveredDocument {
  defaultLineEnding: import('./contracts').LineEnding;
  document: OpenedDocument;
  snapshot: EditorSnapshot;
  originalPath: string | null;
}
