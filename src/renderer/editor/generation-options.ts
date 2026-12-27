import { Facet, StateEffect, StateField } from '@codemirror/state';
import {
  defaultGenerationOptions,
  updateGenerationOptions,
  type GenerationOptions,
} from '../../shared/markdown/generation-options';
export const generationOptions = Facet.define<
  Readonly<GenerationOptions>,
  Readonly<GenerationOptions>
>({ combine: (values) => values.at(-1) ?? defaultGenerationOptions });
export const setGenerationOptions = StateEffect.define<Partial<GenerationOptions>>();
export const generationOptionsState = StateField.define<Readonly<GenerationOptions>>({
  create: () => defaultGenerationOptions,
  update(previous, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setGenerationOptions))
        previous = updateGenerationOptions(previous, effect.value);
    return previous;
  },
  provide: (field) => generationOptions.from(field),
});
