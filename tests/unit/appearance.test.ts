import { it, expect } from 'vitest';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validAppearance, defaults } from '../../src/shared/appearance';
import { defaultAutosave } from '../../src/shared/autosave';
import { Preferences } from '../../src/main/files/preferences';
import { themeCSS } from '../../src/main/themes';

it.each([
  { mode: 'pink' },
  { dark: 'mist' },
  { light: 'user:a.dark.css' },
  { dark: 'user:a.css' },
  { light: 'user:../test.css' },
  { font: 'A' },
  { size: 10 },
  { width: 1441 },
  { size: 12.5 },
  { fonts: { ...defaults.fonts, mono: '</style>' } },
])('rejects invalid settings %j', (fields) => {
  expect(validAppearance({ ...defaults, ...fields })).toBe(false);
});
it.each([
  '@import "file:///x";',
  'h1{color:url(https://x)}',
  'a{color:image-set("x" 1x)}',
  'button{color:red}',
  ':root{font-size:1px}',
  'h2{display:none}',
  'h2{color:</style>}',
  'h2{color:expression(alert())}',
  '.cm-editor{position:absolute}',
  'a{color:var(--x,url(x))}',
])('rejects unsafe theme %s', (css) => expect(() => themeCSS(css)).toThrow());
it('keeps selectors within editor and supports dark user themes', () => {
  expect(validAppearance({ ...defaults, dark: 'user:海 风.dark.css' })).toBe(true);
  expect(themeCSS('h1, .cm-md-block p {color:var(--ink)}')).toBe(
    '.workspace[data-mode] .cm-editor h1,.workspace[data-mode] .cm-editor .cm-md-block p{color:var(--ink)}',
  );
});
it('preserves sibling settings and comments during queued writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'typilex-settings-'));
  try {
    const file = join(dir, 'config.json5');
    await writeFile(file, "{schema:1, // important\n unknown: {appearance: 'keep'}}");
    const prefs = new Preferences(file);
    const appearance = {
      ...defaults,
      light: 'press',
      fonts: { ...defaults.fonts, standard: '宋体' },
    };
    const autosave = { ...defaultAutosave, onSwitch: true };
    await Promise.all([
      prefs.updateAppearance(defaults),
      prefs.update(autosave),
      prefs.updateAppearance(appearance),
    ]);
    const fresh = new Preferences(file);
    expect(await fresh.appearance()).toEqual(appearance);
    expect(await fresh.load()).toEqual(autosave);
    expect(await readFile(file, 'utf8')).toContain("// important\n unknown: {appearance: 'keep'}");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
