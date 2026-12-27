import { Compartment, type EditorState, type StateEffect } from '@codemirror/state';
import { indentUnit } from '@codemirror/language';
import type { EditorSettings } from '../../shared/editor-settings';
import { setCodeOptions } from './code-editing';
import { setInputOptions } from './input-options';
import { setMathNumbering } from './math-state';
import { setSyntaxOptions } from './syntax-options';
import { setGenerationOptions } from './generation-options';
import { setFormattingOptions } from './formatting-options';
import { previewState, previewConfiguration } from './live-preview/runtime';

const spacing = new Compartment();
const focus = new Compartment();
export function editingDefaults(s: EditorSettings) {
  return [
    spacing.of(indentUnit.of(' '.repeat(s.indent))),
    focus.of(previewConfiguration.of({ revealFocusedBlocks: s.reveal })),
  ];
}
export function preferenceChanges(state: EditorState, prev: EditorSettings, s: EditorSettings) {
  const changes: StateEffect<unknown>[] = [];
  function changed<K extends keyof EditorSettings>(keys: K[]) {
    return Object.fromEntries(
      keys.filter((k) => s[k] !== prev[k]).map((k) => [k, s[k]]),
    ) as Partial<Pick<EditorSettings, K>>;
  }
  const input = changed(['emojiAutomatic', 'bracketPairs', 'markdownPairs', 'listAssist']);
  const syntax = changed(['inlineMath', 'subscript', 'superscript', 'highlight', 'diagrams']);
  const generation = changed(['headingStyle', 'orderedStyle', 'bulletMarker']);
  if (Object.keys(input).length) changes.push(setInputOptions.of(input));
  if (Object.keys(syntax).length) changes.push(setSyntaxOptions.of(syntax));
  if (Object.keys(generation).length) changes.push(setGenerationOptions.of(generation));
  if (s.strict !== prev.strict) changes.push(setFormattingOptions.of({ strict: s.strict }));
  if (s.lineNumbers !== prev.lineNumbers)
    changes.push(setCodeOptions.of({ lineNumbers: s.lineNumbers }));
  if (s.numbering !== prev.numbering) changes.push(setMathNumbering.of(s.numbering));
  if (s.indent !== prev.indent)
    changes.push(spacing.reconfigure(indentUnit.of(' '.repeat(s.indent))));
  if (s.reveal !== prev.reveal)
    changes.push(
      focus.reconfigure(
        previewConfiguration.of({
          revealFocusedBlocks: s.reveal,
          sourceMode: state.field(previewState).sourceMode,
        }),
      ),
    );
  return changes;
}
