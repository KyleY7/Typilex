import { Facet, StateEffect, StateField } from '@codemirror/state';

export interface ImageDocument {
  id: string;
  path: string | null;
}
export const imageDocument = Facet.define<ImageDocument | null, ImageDocument | null>({
  combine: (values) => values.at(-1) ?? null,
});
export const setImageDocument = StateEffect.define<ImageDocument>();
export const imageLayoutChanged = StateEffect.define<void>();
export const imageDocumentState = StateField.define<ImageDocument | null>({
  create: (state) => state.facet(imageDocument),
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setImageDocument)) value = effect.value;
    return value;
  },
});
