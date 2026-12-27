import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { codeEditing, setCodeOptions } from '../../src/renderer/editor/code-editing';
import { setFormattingOptions } from '../../src/renderer/editor/formatting-options';
import { setSyntaxOptions } from '../../src/renderer/editor/syntax-options';
import { inputAssist } from '../../src/renderer/editor/input-assist';
import { paragraphTransaction } from '../../src/renderer/editor/paragraph-commands';
import {
  generationOptions,
  setGenerationOptions,
} from '../../src/renderer/editor/generation-options';
import {
  defaultGenerationOptions,
  updateGenerationOptions,
  type GenerationOptions,
  type ParagraphCommand,
} from '../../src/shared/markdown/generation-options';
import { continueMarkdown } from '../../src/renderer/editor/list-assist';

function create(sample: string, options: Partial<GenerationOptions> = {}, all = false) {
  const cursor = sample.indexOf('|'),
    source = sample.replace('|', '');
  let state = EditorState.create({
    doc: source,
    selection: all
      ? { anchor: 0, head: source.length }
      : { anchor: cursor < 0 ? source.length : cursor },
    extensions: [
      codeEditing(() => false),
      inputAssist(() => false),
      history(),
      EditorState.allowMultipleSelections.of(true),
    ],
  });
  state = state.update({ effects: setGenerationOptions.of(options) }).state;
  return state;
}
function apply(state: EditorState, command: ParagraphCommand) {
  const spec = paragraphTransaction(state, command);
  expect(spec).not.toBe(false);
  return state.update(spec || {}).state;
}
function names(state: EditorState) {
  const result: string[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      result.push(node.name);
    },
  });
  return result;
}
describe('generation preferences without source edits', () => {
  it('keeps selected styles through grammar/highlighting reconfiguration and respects disabled Tasks', () => {
    const before = create('#Title|', { headingStyle: 'setext', bulletMarker: '*' }),
      options = before.facet(generationOptions);
    const changed = before.update({
      effects: [
        setFormattingOptions.of({ strict: false }),
        setCodeOptions.of({ highlighting: false }),
        setSyntaxOptions.of({ tasks: false }),
      ],
    }).state;
    expect(changed.facet(generationOptions)).toBe(options);
    expect(changed.doc).toBe(before.doc);
    expect(paragraphTransaction(changed, 'paragraph.task')).toBe(false);
    expect(apply(changed, 'paragraph.h1').doc.toString()).toBe('Title\n===');
    expect(apply(changed, 'paragraph.bullet').doc.toString()).toBe('* Title');
  });
  it('accepts only own known enum values, freezes snapshots and preserves no-ops', () => {
    expect(updateGenerationOptions(defaultGenerationOptions, { headingStyle: 'atx' })).toBe(
      defaultGenerationOptions,
    );
    expect(
      updateGenerationOptions(defaultGenerationOptions, {
        __proto__: { bulletMarker: '*' },
        orderedStyle: 'bad',
      } as never),
    ).toBe(defaultGenerationOptions);
    const value = updateGenerationOptions(defaultGenerationOptions, { orderedStyle: 'one' });
    expect(Object.isFrozen(value)).toBe(true);
    expect(value.orderedStyle).toBe('one');
    const before = create('text|'),
      after = before.update({
        effects: setGenerationOptions.of({ headingStyle: 'setext', bulletMarker: '*' }),
      }).state;
    expect(after.doc).toBe(before.doc);
    expect(after.selection).toBe(before.selection);
    expect(after.facet(generationOptions).bulletMarker).toBe('*');
  });
});
describe('headings edit markers in one source transaction', () => {
  it.each([
    ['text|', 'paragraph.h1', {}, '# text'],
    ['text|', 'paragraph.h2', { headingStyle: 'setext' }, 'text\n---'],
    ['text|', 'paragraph.h1', { headingStyle: 'setext' }, 'text\n==='],
    ['text|', 'paragraph.h3', { headingStyle: 'setext' }, '### text'],
    ['# text ###|', 'paragraph.h2', {}, '## text'],
    ['# text ###|', 'paragraph.h1', { headingStyle: 'setext' }, 'text\n==='],
    ['text|\n===', 'paragraph.h3', {}, '### text'],
    ['one\ntwo|\n===', 'paragraph.h3', {}, '### one two'],
    ['one\ntwo|', 'paragraph.h2', { headingStyle: 'setext' }, 'one\ntwo\n---'],
    ['# text|', 'paragraph.text', {}, 'text'],
    ['one\ntwo|\n===', 'paragraph.text', {}, 'one\ntwo'],
    ['> text|', 'paragraph.h2', { headingStyle: 'setext' }, '> text\n> ---'],
    ['- text|', 'paragraph.h1', { headingStyle: 'setext' }, '- text\n  ==='],
    ['> - text|', 'paragraph.h1', { headingStyle: 'setext' }, '> - text\n>   ==='],
    ['> first\n> second|', 'paragraph.h1', {}, '> # first second'],
    ['- [x] text|', 'paragraph.h2', {}, '- ## text'],
    [
      'text[^n]\n\n[^n]: title|',
      'paragraph.h2',
      { headingStyle: 'setext' },
      'text[^n]\n\n[^n]: title\n    ---',
    ],
    ['[^n]: first\n    continued|', 'paragraph.h1', {}, '[^n]: # first continued'],
    ['> [^n]: title|', 'paragraph.h1', { headingStyle: 'setext' }, '> [^n]: title\n>     ==='],
    ['[TOC]|', 'paragraph.h2', {}, '## [TOC]'],
    ['|', 'paragraph.h1', { headingStyle: 'setext' }, '# '],
  ] as const)('formats %s with %s', (source, command, options, expected) => {
    const initial = create(source, options),
      next = apply(initial, command);
    expect(next.doc.toString()).toBe(expected);
    if (command.startsWith('paragraph.h'))
      expect(names(next)).toContain(
        ('headingStyle' in options &&
        options.headingStyle === 'setext' &&
        ['paragraph.h1', 'paragraph.h2'].includes(command) &&
        source !== '|'
          ? 'SetextHeading'
          : 'ATXHeading') + command.at(-1),
      );
    let restored = next;
    expect(
      undo({
        state: next,
        dispatch: (transaction) => {
          restored = transaction.state;
        },
      }),
    ).toBe(true);
    expect(restored.doc.toString()).toBe(initial.doc.toString());
  });
  it('keeps the UTF-16 cursor in the body before an added underline and preserves reverse selections', () => {
    const state = create('中文😀|', { headingStyle: 'setext' }),
      next = apply(state, 'paragraph.h1');
    expect(next.selection.main.head).toBe(4);
    const reverse = create('中文😀', {}).update({ selection: { anchor: 4, head: 0 } }).state,
      heading = apply(reverse, 'paragraph.h2');
    expect(heading.selection.main.anchor).toBe(7);
    expect(heading.selection.main.head).toBe(3);
  });
  it('deduplicates two cursors in the same paragraph', () => {
    const state = create('text').update({
      selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(3)]),
    }).state;
    const result = apply(state, 'paragraph.h1');
    expect(result.doc.toString()).toBe('# text');
    expect(result.selection.ranges.map((r) => r.head)).toEqual([3, 5]);
  });
});
describe('list generation and container indentation', () => {
  it.each([
    ['text|', 'paragraph.bullet', {}, '- text'],
    ['text|', 'paragraph.bullet', { bulletMarker: '*' }, '* text'],
    ['text|', 'paragraph.ordered', {}, '1. text'],
    ['text|', 'paragraph.task', { bulletMarker: '*' }, '* [ ] text'],
    ['- [X] text|', 'paragraph.task', { bulletMarker: '*' }, '* [X] text'],
    ['- [x] text|', 'paragraph.bullet', {}, '- text'],
    [
      '- text|\n  continuation\n  - child',
      'paragraph.ordered',
      {},
      '1. text\n   continuation\n   - child',
    ],
    [
      '123. text|\n     continuation\n     - child',
      'paragraph.bullet',
      {},
      '- text\n  continuation\n  - child',
    ],
    [
      '> - text|\n>   continued\n>   - child',
      'paragraph.ordered',
      {},
      '> 1. text\n>    continued\n>    - child',
    ],
    ['first\ncontinued|', 'paragraph.bullet', {}, '- first\n  continued'],
    ['> first\n> continued|', 'paragraph.bullet', {}, '> - first\n>   continued'],
    ['# title|', 'paragraph.bullet', {}, '- title'],
    ['title|\n===', 'paragraph.ordered', {}, '1. title'],
    ['[^n]: first\n    continued|', 'paragraph.bullet', {}, '[^n]: - first\n      continued'],
    [
      '[^n]: - first|\n      continued',
      'paragraph.ordered',
      {},
      '[^n]: 1. first\n       continued',
    ],
    ['|', 'paragraph.task', {}, '- [ ] '],
  ] as const)('generates %s as %s', (sample, command, options, expected) => {
    const initial = create(sample, options),
      next = apply(initial, command);
    expect(next.doc.toString()).toBe(expected);
    expect(names(next)).toContain(command === 'paragraph.ordered' ? 'OrderedList' : 'BulletList');
    let restored = next;
    expect(
      undo({
        state: next,
        dispatch: (transaction) => {
          restored = transaction.state;
        },
      }),
    ).toBe(true);
    expect(restored.doc.toString()).toBe(initial.doc.toString());
  });
  it('numbers selected paragraphs and all-1 items without touching neighboring text', () => {
    for (const [options, expected] of [
      [{}, '1. first\n\n2. second'],
      [{ orderedStyle: 'one' }, '1. first\n\n1. second'],
    ] as const)
      expect(
        apply(create('first\n\nsecond', options, true), 'paragraph.ordered').doc.toString(),
      ).toBe(expected);
    expect(
      apply(
        create('- one\n- two', { orderedStyle: 'one' }, true),
        'paragraph.ordered',
      ).doc.toString(),
    ).toBe('1. one\n1. two');
  });
  it('adjusts a selected parent and child once per indentation layer', () => {
    const source = '- parent\n  - child\n    continued\n- sibling',
      next = apply(create(source, {}, true), 'paragraph.ordered');
    expect(next.doc.toString()).toBe('1. parent\n   1. child\n      continued\n2. sibling');
    expect(names(next).filter((name) => name === 'OrderedList')).toHaveLength(2);
  });
  it('normalizes only structural tab prefixes when their marker width changes and undoes exactly', () => {
    const source = '- parent\n\t- child|\n\t  continued',
      initial = create(source),
      next = apply(initial, 'paragraph.ordered');
    expect(next.doc.toString()).toBe('- parent\n\t1. child\n       continued');
    let restored = next;
    expect(
      undo({
        state: next,
        dispatch: (transaction) => {
          restored = transaction.state;
        },
      }),
    ).toBe(true);
    expect(restored.doc.toString()).toBe(initial.doc.toString());
  });
  it('keeps generated numbers inside the nine-digit GFM source limit', () => {
    const next = apply(create('999999999. first\n1. second', {}, true), 'paragraph.ordered');
    expect(next.doc.toString()).toBe('999999999. first\n1. second');
    expect(names(next).filter((name) => name === 'ListItem')).toHaveLength(2);
  });
});
describe('all-1 continuation uses the public Markdown command', () => {
  it.each([
    ['3. [x] item|', 'increment', '3. [x] item\n4. [ ] '],
    ['3. [ ] |', 'increment', ''],
    ['3. [ ] |', 'one', ''],
    ['1. [x] done\n2. [ ] |', 'increment', '1. [x] done\n'],
    ['> 3. [ ] |', 'one', '> '],
    ['- parent\n  1. [ ] |', 'increment', '- parent\n- '],
    ['3. parent\n   8. [ ] |', 'increment', '3. parent\n4. '],
    ['3. parent\n   8. [ ] |', 'one', '3. parent\n1. '],
    ['- [x] parent\n  1. [ ] |', 'increment', '- [x] parent\n- [ ] '],
    ['999999999. item|', 'increment', '999999999. item\n1. '],
  ] as const)('continues ordered tasks or exits one level: %s', (sample, strategy, expected) => {
    const before = create(sample, { orderedStyle: strategy });
    let next = before;
    expect(
      continueMarkdown({
        state: before,
        dispatch: (transaction) => {
          next = transaction.state;
        },
      }),
    ).toBe(true);
    expect(next.doc.toString()).toBe(expected);
    expect(next.selection.main.head).toBe(next.doc.length);
    let restored = next;
    expect(
      undo({
        state: next,
        dispatch: (transaction) => {
          restored = transaction.state;
        },
      }),
    ).toBe(true);
    expect(restored.doc.toString()).toBe(before.doc.toString());
  });
  it.each(['increment', 'one'] as const)(
    'continues two ordered task cursors with %s numbering in one edit',
    (strategy) => {
      const source = '3. [x] a\n4. [ ] b';
      const before = create(source, { orderedStyle: strategy }).update({
        selection: EditorSelection.create([
          EditorSelection.cursor(8),
          EditorSelection.cursor(source.length),
        ]),
      }).state;
      let next = before;
      expect(
        continueMarkdown({
          state: before,
          dispatch: (transaction) => {
            next = transaction.state;
          },
        }),
      ).toBe(true);
      expect(next.doc.toString()).toBe(
        strategy === 'one'
          ? '3. [x] a\n1. [ ] \n4. [ ] b\n1. [ ] '
          : '3. [x] a\n4. [ ] \n5. [ ] b\n6. [ ] ',
      );
      expect(next.selection.ranges).toHaveLength(2);
      for (const range of next.selection.ranges)
        expect(next.doc.sliceString(range.head - 4, range.head)).toBe('[ ] ');
    },
  );
  it.each([
    ['7. item|', '7. item\n1. '],
    ['7) item|', '7) item\n1) '],
    ['7. [x] item|', '7. [x] item\n1. [ ] '],
    ['7. item|\n8. next', '7. item\n1. \n8. next'],
    ['> 7. item|', '> 7. item\n> 1. '],
    ['- bullet|', '- bullet\n- '],
    ['> quote|', '> quote\n> '],
    ['1. text\n1. |', '1. text\n'],
    ['1. first\n\n1. second|', '1. first\n\n1. second\n\n1. '],
    ['1. first\n\n1. second\n\n1. |', '1. first\n\n1. second\n\n'],
  ])('continues %s without renumbering existing source', (sample, expected) => {
    const before = create(sample, { orderedStyle: 'one' });
    let next = before;
    expect(
      continueMarkdown({
        state: before,
        dispatch: (transaction) => {
          next = transaction.state;
        },
      }),
    ).toBe(true);
    expect(next.doc.toString()).toBe(expected);
  });
});
describe('source-only protected regions', () => {
  it.each([
    '```md\ntext|\n```',
    '    text|',
    '$$\nx|\n$$',
    '---\ntitle: text|\n---',
    '<div>\ntext|\n</div>',
    '| A | B |\n| - | - |\n| text| | more |',
  ])('does not restructure %s', (sample) => {
    const state = create(sample);
    expect(paragraphTransaction(state, 'paragraph.h1')).toBe(false);
    expect(paragraphTransaction(state, 'paragraph.bullet')).toBe(false);
  });
  it('blocks readonly source', () => {
    const state = EditorState.create({
      doc: 'text',
      extensions: [codeEditing(() => false), EditorState.readOnly.of(true)],
    });
    expect(paragraphTransaction(state, 'paragraph.h1')).toBe(false);
  });
});
