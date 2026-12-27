import { it, expect } from 'vitest';
import { resolve } from 'node:path';
import { launchPaths } from '../../src/main/launch';
import { bind, overrides, normalizeKey, type Binding } from '../../src/shared/shortcuts';

const rows: Binding[] = [
  { label: '粗体', id: 'format.bold', key: 'CmdOrCtrl+B', original: 'CmdOrCtrl+B' },
  { label: '斜体', id: 'format.italic', key: 'CmdOrCtrl+I', original: 'CmdOrCtrl+I' },
];
it('resolves once against launching directory, handles -- and skips switches and URLs', () => {
  const dir = resolve('目录');
  expect(
    launchPaths(
      ['--inspect=0', './a b.md', 'a b.md', 'https://abc.test', 'mailto:abc', '--', '-记录.md'],
      dir,
    ),
  ).toEqual([resolve(dir, 'a b.md'), resolve(dir, '-记录.md')]);
  expect(
    launchPaths(
      Array.from({ length: 300 }, (_, i) => String(i)),
      dir,
    ),
  ).toHaveLength(257);
});
it('checks final assignments so keys can trade places', () => {
  expect(overrides(bind(rows, { 粗体: 'Ctrl+i', 斜体: 'cmd+b' }))).toEqual({
    粗体: 'CmdOrCtrl+I',
    斜体: 'CmdOrCtrl+B',
  });
  expect(overrides(bind(rows, { 粗体: '' }))).toEqual({ 粗体: '' });
  expect(overrides(bind(rows, { 斜体: 'Ctrl+I' }))).toEqual({});
  expect(normalizeKey('SHIFT + Mod + Alt + b')).toBe('CmdOrCtrl+Alt+Shift+B');
});
it.each([
  'Ctrl+i',
  'ctrl+c',
  'cmd+shift+v',
  'ctrl+x',
  'CTRL+Q',
  'Alt+F4',
  'a',
  'CmdOrCtrl+Ctrl+T',
  'Ctrl+bad',
  'F25',
  'Cmd+Shift+',
])('rejects %s', (input) => {
  expect(() => bind(rows, { 粗体: input })).toThrow();
});
it.each([null, [], { foo: 'Ctrl+A' }, { 粗体: 1 }])('rejects malformed input %j', (value) => {
  expect(() => bind(rows, value)).toThrow();
});
