import { Facet, StateEffect, StateField } from '@codemirror/state';
import {
  defaultSyntaxOptions,
  updateSyntaxOptions,
  type SyntaxOptions,
  type SyntaxFeature,
} from '../../shared/markdown/syntax-options';

export const syntaxOptions = Facet.define<SyntaxOptions, SyntaxOptions>({
  combine: (values) => values.at(-1) ?? defaultSyntaxOptions,
});
export const setSyntaxOptions = StateEffect.define<Partial<Record<SyntaxFeature, boolean>>>();
export const syntaxOptionsState = StateField.define<SyntaxOptions>({
  create: () => defaultSyntaxOptions,
  update(previous, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setSyntaxOptions)) previous = updateSyntaxOptions(previous, effect.value);
    return previous;
  },
  provide: (field) => syntaxOptions.from(field),
});
