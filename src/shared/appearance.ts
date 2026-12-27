export type Mode = 'light' | 'dark';
export type Appearance = Mode | 'system';
export const builtins = [
  { id: 'paper', name: '素白', mode: 'light' },
  { id: 'mist', name: '薄雾', mode: 'light' },
  { id: 'press', name: '印刷', mode: 'light' },
  { id: 'ink', name: '墨黑', mode: 'dark' },
  { id: 'voyage', name: '夜航', mode: 'dark' },
] as const;
export interface CustomTheme {
  id: string;
  name: string;
  mode: Mode;
  css: string;
}
export interface ThemeList {
  themes: CustomTheme[];
  warnings: string[];
}
export const families = ['standard', 'serif', 'sans', 'mono'] as const;
export interface AppearanceSettings {
  mode: Appearance;
  light: string;
  dark: string;
  size: number;
  width: number;
  fonts: Record<(typeof families)[number], string>;
}
export const defaults: AppearanceSettings = {
  mode: 'system',
  light: 'paper',
  dark: 'ink',
  size: 0,
  width: 780,
  fonts: { standard: '', serif: '', sans: '', mono: '' },
};
export function validAppearance(value: unknown): value is AppearanceSettings {
  const v = value as AppearanceSettings;
  return (
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v).length === 6 &&
    ['light', 'dark', 'system'].includes(v.mode) &&
    (['light', 'dark'] as const).every(
      (mode) =>
        typeof v[mode] === 'string' &&
        (builtins.some((t) => t.mode === mode && t.id === v[mode]) ||
          (/^user:[\p{L}\p{N} ._-]{1,96}\.css$/iu.test(v[mode]) &&
            /\.dark\.css$/i.test(v[mode]) === (mode === 'dark'))),
    ) &&
    Number.isInteger(v.size) &&
    (v.size === 0 || (v.size >= 11 && v.size <= 36)) &&
    Number.isInteger(v.width) &&
    v.width >= 480 &&
    v.width <= 1440 &&
    !!v.fonts &&
    Object.keys(v.fonts).length === 4 &&
    families.every(
      (k) => typeof v.fonts[k] === 'string' && /^[\p{L}\p{M}\p{N}_ .()-]{0,80}$/u.test(v.fonts[k]),
    )
  );
}
