import { Facet, StateEffect, StateField } from '@codemirror/state';
import {
  defaultFormattingOptions,
  updateFormattingOptions,
  type FormattingOptions,
} from '../../shared/markdown/formatting-options';
export const formattingOptions = Facet.define<
  Readonly<FormattingOptions>,
  Readonly<FormattingOptions>
>({
  combine: (values) => values.at(-1) ?? defaultFormattingOptions,
});
export const setFormattingOptions = StateEffect.define<Partial<FormattingOptions>>();
export const formattingOptionsState = StateField.define<Readonly<FormattingOptions>>({
  create: () => defaultFormattingOptions,
  update(previous, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setFormattingOptions))
        previous = updateFormattingOptions(previous, effect.value);
    return previous;
  },
  provide: (field) => formattingOptions.from(field),
});
