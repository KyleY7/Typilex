import { tr } from '../../shared/i18n';
import type { DesktopApi } from '../../shared/contracts';

import {
  defaults,
  families,
  builtins,
  validAppearance,
  type Appearance,
  type ThemeList,
  type AppearanceSettings,
} from '../../shared/appearance';
const storageKey = 'myeditor.appearance';
const system = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();
let settings = defaults;
let list: ThemeList = { themes: [], warnings: [] };
let current = { settings, list, name: '', custom: false, warning: '' };
let style: HTMLStyleElement | undefined;
let pending = false;
let composing = false;
let deferred: string | undefined;
try {
  const stored = localStorage.getItem(storageKey);
  if (stored === 'light' || stored === 'dark') settings = { ...defaults, mode: stored };
} catch {
  // A read-only profile still supports appearance for the current session.
}
let desktop: DesktopApi;

function apply(warning = ''): void {
  if (composing) {
    deferred = warning;
    return;
  }
  const preference = settings.mode;
  const theme = preference === 'system' ? (system.matches ? 'dark' : 'light') : preference;
  const root = document.documentElement;
  const palette = settings[theme];
  const custom = list.themes.find((t) => t.id === palette);
  const chosen =
    custom ??
    builtins.find((t) => t.id === palette) ??
    builtins.find((t) => t.id === defaults[theme])!;
  root.dataset.theme = theme;
  root.dataset.appearance = preference;
  root.dataset.palette = chosen.id;
  root.style.colorScheme = theme;
  root.style.setProperty('--reading-width', settings.width + 'px');
  root.style.setProperty('--reading-size', (settings.size || 16) + 'px');
  for (const family of families) {
    const font = settings.fonts[family].trim();
    if (font)
      root.style.setProperty(
        '--font-' + family,
        '"' +
          font +
          '",' +
          (family === 'mono' ? 'monospace' : family === 'sans' ? 'sans-serif' : 'serif'),
      );
    else root.style.removeProperty('--font-' + family);
  }
  if (style) style.textContent = custom?.css ?? '';
  void desktop.setWindowAppearance(
    theme,
    getComputedStyle(root).getPropertyValue('--paper').trim(),
  );
  current = { settings, list, name: chosen.name, custom: !!custom, warning };
  listeners.forEach((listener) => listener());
}

export function initializeAppearance(api: DesktopApi): void {
  desktop = api;
  document.addEventListener(
    'compositionstart',
    () => {
      composing = true;
    },
    true,
  );
  document.addEventListener(
    'compositionend',
    () => {
      composing = false;
      queueMicrotask(() => {
        if (!composing && deferred !== undefined) {
          const warning = deferred;
          deferred = undefined;
          apply(warning);
        }
      });
    },
    true,
  );
  style = document.createElement('style');
  style.nonce = document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content ?? '';
  document.head.append(style);
  api.onAppearance((value) => {
    if (!pending && validAppearance(value)) {
      settings = value;
      apply();
    }
  });
  api.onThemes((value) => {
    list = value;
    apply();
  });
  void refreshThemes(false);
  apply();
  system.addEventListener('change', () => {
    if (settings.mode === 'system') apply();
  });
}

export async function refreshThemes(open: boolean) {
  const result = await desktop.themeFolder(open);
  if (result.ok) {
    list = result.value;
    apply();
  } else apply(result.error.message);
}
export function restoreAppearance(value?: AppearanceSettings) {
  if (value && validAppearance(value) && !pending) {
    settings = value;
    apply();
  }
}
export async function saveAppearance(value: AppearanceSettings) {
  if (!validAppearance(value)) throw Error(tr('请检查字体名称、字号与行宽。'));
  const previous = settings;
  pending = true;
  settings = value;
  apply();
  try {
    const result = await desktop.saveAppearance(value);
    if (!result.ok) throw Error(result.error.message);
  } catch (error) {
    if (settings === value) {
      settings = previous;
      apply(String(error));
    }
    throw error;
  } finally {
    if (settings === value || settings === previous) pending = false;
  }
}
export function setAppearance(mode: Appearance) {
  void saveAppearance({ ...settings, mode }).catch(() => undefined);
}

export const getAppearance = () => current;
export function subscribeAppearance(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
