import { describe, expect, it } from 'vitest';
import { EditorState, EditorSelection, Text } from '@codemirror/state';
import { CompletionContext } from '@codemirror/autocomplete';
import { createMarkdownSupport } from '../../src/renderer/editor/markdown-parser';
import { emojiCompletion } from '../../src/renderer/editor/emoji-completion';
import { inputOptions, setInputOptions } from '../../src/renderer/editor/input-options';
import { emojiForName, emojiNames } from '../../src/shared/markdown/emoji';
import { renderDecisions } from '../../src/renderer/editor/live-preview/decisions';

function create(sample: string) {
  const marker = sample.includes('¦') ? '¦' : '|';
  const position = sample.indexOf(marker),
    doc = sample.replace(marker, '');
  return EditorState.create({
    doc,
    selection: { anchor: position < 0 ? doc.length : position },
    extensions: [createMarkdownSupport(), inputOptions],
  });
}
function complete(sample: string, explicit = false) {
  const state = create(sample);
  return emojiCompletion(new CompletionContext(state, state.selection.main.head, explicit));
}
describe('emoji names and completion', () => {
  it('has a unique non-empty Unicode mapping for every bundled alias', () => {
    expect(emojiNames.length).toBeGreaterThan(1800);
    expect(new Set(emojiNames.map((entry) => entry.name)).size).toBe(emojiNames.length);
    for (const entry of emojiNames) expect(emojiForName(entry.name)).toBe(entry.emoji);
    expect(emojiForName('smile')).toBe('😄');
    expect(emojiForName('+1')).toBe('👍');
    for (const name of ['constructor', '__proto__', 'not_real', 'SMILE'])
      expect(emojiForName(name)).toBeUndefined();
  });
  it('completes a full shortcode and includes an existing final colon once', () => {
    const result = complete('😀 :smi|:');
    expect(result?.from).toBe(3);
    expect(result?.to).toBe(8);
    expect(result?.options.some((option) => option.label === ':smile:')).toBe(true);
    expect(result?.options.length).toBeLessThanOrEqual(64);
  });
  it('uses a two-character automatic threshold but allows manual suggestions', () => {
    expect(complete(':s|')).toBeNull();
    expect(complete(':|', true)?.options.length).toBe(64);
    const initial = create(':smi|'),
      disabled = initial.update({ effects: setInputOptions.of({ emojiAutomatic: false }) }).state;
    expect(
      emojiCompletion(new CompletionContext(disabled, disabled.selection.main.head, false)),
    ).toBeNull();
    expect(
      emojiCompletion(new CompletionContext(disabled, disabled.selection.main.head, true))?.options
        .length,
    ).toBeGreaterThan(0);
  });
  it.each([
    'word:smi|',
    'https://smi|',
    '\\:smi|',
    '`:smi|`',
    '```md\n:smi|\n```',
    '    :smi|',
    '$:smi|$',
    '---\na: :smi|\n---',
    '<a title=":smi|">',
    '[id]: https://x/:smi|',
  ])('does not suggest in %s', (sample) => {
    expect(complete(sample, true)).toBeNull();
  });
  it.each(['# :smi|', '> :smi|', '- :smi|', '| :smi¦ | B |\n| - | - |'])(
    'supports prose in %s',
    (sample) => {
      expect(complete(sample)?.options.some((option) => option.label === ':smile:')).toBe(true);
    },
  );
});
describe('emoji source presentation', () => {
  const parser = createMarkdownSupport().language.parser;
  const decide = (source: string, at = source.length, sourceMode = false) =>
    renderDecisions(Text.of(source.split('\n')), parser.parse(source), EditorSelection.single(at), {
      sourceMode,
    });
  it('replaces known names without changing source or their UTF-16 range', () => {
    const source = '甲😀 :smile: :+1: :not_real:\n\nend',
      result = decide(source);
    expect(
      result.inlineWidgets
        .filter((widget) => widget.kind === 'emoji')
        .map((widget) => [source.slice(widget.from, widget.to), widget.text]),
    ).toEqual([
      [':smile:', '😄'],
      [':+1:', '👍'],
    ]);
    expect(
      decide(source, source.indexOf('smile')).inlineWidgets.some((widget) => widget.text === '😄'),
    ).toBe(false);
    expect(decide(source, source.length, true).inlineWidgets).toEqual([]);
  });
  it.each([
    '\\:smile:',
    '`:smile:`',
    '```md\n:smile:\n```',
    '    :smile:',
    '$:smile:$',
    '<span title=":smile:">text</span>',
  ])('keeps protected or escaped source literal: %s', (sample) => {
    expect(decide(sample + '\n\nend').inlineWidgets.some((widget) => widget.kind === 'emoji')).toBe(
      false,
    );
  });
  it('carries emoji into heading and table source runs', () => {
    const source = '# :smile:\n\n| A | B |\n| - | - |\n| :+1: | x |\n\nend',
      result = decide(source);
    const serialized = JSON.stringify(result.blockWidgets);
    expect(serialized).toContain('😄');
    expect(serialized).toContain('👍');
  });
});
