import { Facet, StateEffect, StateField } from '@codemirror/state';
import type { SmartPunctuationMode } from '../../shared/markdown/smart-punctuation';

export interface InputOptions {
  emojiAutomatic: boolean;
  bracketPairs: boolean;
  markdownPairs: boolean;
  listAssist: boolean;
  smartPunctuation: SmartPunctuationMode;
}
export const defaultInputOptions: Readonly<InputOptions> = Object.freeze({
  emojiAutomatic: true,
  bracketPairs: true,
  markdownPairs: true,
  listAssist: true,
  smartPunctuation: 'off',
});
export const smartPunctuationMode = Facet.define<SmartPunctuationMode, SmartPunctuationMode>({
  combine: (values) => values.at(-1) ?? 'off',
});
export const setInputOptions = StateEffect.define<Partial<InputOptions>>();
export const inputOptions = StateField.define<Readonly<InputOptions>>({
  create: () => defaultInputOptions,
  update(previous, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setInputOptions)) previous = { ...previous, ...effect.value };
    return previous;
  },
  provide: (field) => smartPunctuationMode.from(field, (options) => options.smartPunctuation),
});
