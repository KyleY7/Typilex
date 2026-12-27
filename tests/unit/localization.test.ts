import { expect, it, afterEach } from 'vitest';
import messages from '../../src/shared/messages.json';
import { tr, setLocale } from '../../src/shared/i18n';
import { bind, overrides, type Binding } from '../../src/shared/shortcuts';
afterEach(() => setLocale('zh-CN'));
it('all localized templates retain each interpolation exactly once and never reinterpret user input', () => {
  const variables = (s: string) => s.match(/\{\d+\}/g)?.sort() ?? [];
  for (const [key, translations] of Object.entries(messages)) {
    expect(translations).toHaveLength(2);
    for (const text of translations) {
      expect(text.length).toBeGreaterThan(0);
      expect(variables(text), key).toEqual(variables(key));
    }
  }
  for (const locale of ['zh-CN', 'zh-TW', 'en'] as const) {
    setLocale(locale);
    expect(tr('保存“{0}”的修改？', '{0} 文件 $&')).toContain('{0} 文件 $&');
    expect(tr('__proto__')).toBe('__proto__');
  }
});
it('localized shortcuts round trip by stable name and reject duplicate aliases and conflicts', () => {
  const rows: Binding[] = [
    { label: '粗体', id: 'format.bold', key: 'CmdOrCtrl+B', original: 'CmdOrCtrl+B' },
  ];
  setLocale('en');
  const saved = overrides(bind(rows, { Bold: 'Ctrl+Alt+B' }));
  expect(saved).toEqual({ 粗体: 'CmdOrCtrl+Alt+B' });
  expect(() => bind(rows, { Bold: 'Ctrl+C' })).toThrow(/Shortcut conflict/);
  expect(() => bind(rows, { Bold: '', 粗体: 'Ctrl+J' })).toThrow();
  setLocale('zh-TW');
  expect(overrides(bind(rows, saved))).toEqual(saved);
  expect(tr('粗体')).toBe('粗體');
});
