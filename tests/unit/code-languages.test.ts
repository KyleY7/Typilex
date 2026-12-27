import { describe, expect, it, vi } from 'vitest';
import { LanguageDescription, LanguageSupport, StreamLanguage } from '@codemirror/language';
import { classHighlighter, highlightTree } from '@lezer/highlight';
import { CodeLanguageRegistry } from '../../src/renderer/editor/code-languages';
const plain = () =>
  new LanguageSupport(
    StreamLanguage.define({
      token(stream) {
        stream.skipToEnd();
        return null;
      },
    }),
  );
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
function fixture() {
  let resolve!: (support: LanguageSupport) => void;
  const load = vi.fn(
    () =>
      new Promise<LanguageSupport>((done) => {
        resolve = done;
      }),
  );
  const registry = new CodeLanguageRegistry([LanguageDescription.of({ name: 'Fixture', load })]);
  return {
    registry,
    load,
    resolve: () => resolve(plain()),
    description: registry.resolve('fixture')!,
  };
}
describe('lazy code language registry', () => {
  it('registers metadata without loading any module, and resolves exact names and aliases only', () => {
    const { registry, load } = fixture();
    expect(registry.metadata).toEqual([
      { name: 'Fixture', fence: 'fixture', aliases: ['fixture'] },
    ]);
    expect(registry.resolve('FIXTURE extra')).toBe(registry.resolve('fixture'));
    for (const info of ['', 'unknown', '../../fixture', 'my-fixture-language', 'https://fixture'])
      expect(registry.resolve(info)).toBeNull();
    expect(load).not.toHaveBeenCalled();
    expect(registry.cacheVersion()).toBe(0);
  });
  it('deduplicates concurrent module loads and increments the generation only after support is published', async () => {
    const { registry, description, load, resolve } = fixture();
    const first = description.load();
    expect(description.load()).toBe(first);
    expect(registry.cacheVersion()).toBeUndefined();
    resolve();
    expect(await first).toBeInstanceOf(LanguageSupport);
    expect(description.support).toBeDefined();
    expect(registry.cacheVersion()).toBe(1);
    await description.load();
    expect(load).toHaveBeenCalledTimes(1);
    expect(registry.cacheVersion()).toBe(1);
  });
  it('holds genuine module completion while composition is guarded and releases without another input', async () => {
    const { registry, description, resolve } = fixture();
    let composing = true;
    const dispose = registry.guard(() => composing),
      pending = description.load();
    resolve();
    await flush();
    expect(description.support).toBeUndefined();
    expect(registry.cacheVersion()).toBeUndefined();
    registry.flush();
    await flush();
    expect(description.support).toBeUndefined();
    composing = false;
    registry.flush();
    await pending;
    expect(description.support).toBeDefined();
    expect(registry.cacheVersion()).toBe(1);
    dispose();
  });
  it('releases a held load when its editor is destroyed, but waits for another composing editor', async () => {
    const { registry, description, resolve } = fixture();
    const first = registry.guard(() => true),
      second = registry.guard(() => true),
      pending = description.load();
    resolve();
    await flush();
    first();
    await flush();
    expect(description.support).toBeUndefined();
    second();
    await pending;
    expect(description.support).toBeDefined();
  });
  it('contains module failures as plain code without an unhandled parse rejection', async () => {
    const registry = new CodeLanguageRegistry([
      LanguageDescription.of({
        name: 'Broken',
        load: async () => {
          throw new Error('controlled missing module');
        },
      }),
    ]);
    const description = registry.resolve('broken')!;
    const support = await description.load();
    expect(support.language.parser.parse('中文😀').length).toBe(4);
    expect(registry.error('broken')).toBe('controlled missing module');
    expect(registry.cacheVersion()).toBe(1);
  });
});
const registry = new CodeLanguageRegistry();
describe('pinned language catalogue', () => {
  it('has more than eighty entries, immutable metadata, common aliases and no arbitrary import paths', () => {
    expect(registry.metadata).toHaveLength(143);
    expect(Object.isFrozen(registry.metadata)).toBe(true);
    for (const [alias, name] of [
      ['js', 'JavaScript'],
      ['TS', 'TypeScript'],
      ['py', 'Python'],
      ['rs', 'Rust'],
      ['sh', 'Shell'],
      ['yml', 'YAML'],
      ['application/json', 'JSON'],
    ])
      expect(registry.resolve(alias!)?.name).toBe(name);
    expect(registry.resolve('my-python-plugin')).toBeNull();
  });
  it.each(registry.metadata)(
    'loads and parses the actual $name package',
    async ({ fence, name }) => {
      const description = registry.resolve(fence);
      expect(description?.name).toBe(name);
      const support = await description!.load(),
        source = 'value = "中文😀"\n';
      expect(support).toBeInstanceOf(LanguageSupport);
      expect(support.language.parser.parse(source).length).toBe(source.length);
      expect(registry.error(fence)).toBeUndefined();
    },
  );
  it.each([
    ['js', 'const 中文 = "😀";', 'const'],
    ['python', 'def 中文(x):\n    return "😀"', 'def'],
    ['rust', 'fn main() { let x = 42; }', 'fn'],
    ['css', 'a {color: red}', 'color'],
    ['sql', 'SELECT 1 FROM tab;', 'SELECT'],
    ['bash', 'if true; then echo "中文"; fi', 'if'],
    ['yaml', 'title: "中文😀"', 'title'],
    ['markdown', '**bold**', 'bold'],
  ])(
    'produces real highlight tokens for %s with exact UTF-16 slices',
    async (name, source, expected) => {
      const support = await registry.resolve(name)!.load(),
        tokens: Array<{ from: number; to: number; value: string }> = [];
      highlightTree(
        support.language.parser.parse(source),
        classHighlighter,
        (from, to, classes) => {
          if (classes) tokens.push({ from, to, value: source.slice(from, to) });
        },
      );
      expect(tokens.map((token) => token.value)).toContain(expected);
      expect(
        tokens.every(
          (token) => token.from >= 0 && token.to <= source.length && token.to > token.from,
        ),
      ).toBe(true);
    },
  );
});
