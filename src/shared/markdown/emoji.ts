import { gemoji, nameToEmoji } from 'gemoji';

export function emojiForName(name: string): string | undefined {
  return Object.hasOwn(nameToEmoji, name) ? nameToEmoji[name] : undefined;
}

export const emojiNames: readonly { name: string; emoji: string }[] = Object.freeze(
  gemoji
    .flatMap((entry) => entry.names.map((name) => Object.freeze({ name, emoji: entry.emoji })))
    .sort((left, right) => left.name.localeCompare(right.name, 'en')),
);
