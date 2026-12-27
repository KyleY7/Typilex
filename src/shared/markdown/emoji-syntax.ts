import type { MarkdownConfig } from '@lezer/markdown';

/** The upstream word-only rule omits the public +1/-1 aliases. */
export const emojiSyntax: MarkdownConfig = {
  parseInline: [
    {
      name: 'Emoji',
      parse(context, next, position) {
        if (next !== 58) return -1;
        const match = /^[a-zA-Z0-9_+-]{1,64}:/.exec(
          context.slice(position + 1, Math.min(context.end, position + 66)),
        );
        return match
          ? context.addElement(context.elt('Emoji', position, position + 1 + match[0].length))
          : -1;
      },
    },
  ],
};
