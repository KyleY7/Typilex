import messages from './messages.json';
import type { EditorSettings } from './editor-settings';
type Locale = EditorSettings['locale'];
let locale: Locale = 'zh-CN';
export function setLocale(value: Locale) {
  locale = value;
  if (typeof document !== 'undefined') document.documentElement.lang = value;
}
export function tr(key: string, ...args: unknown[]): string {
  const pair = Object.hasOwn(messages, key) ? messages[key as keyof typeof messages] : undefined;
  const value = locale === 'zh-CN' || !pair ? key : pair[locale === 'en' ? 0 : 1];
  return args.length
    ? value.replace(/\{(\d+)\}/g, (token, index) =>
        Number(index) < args.length ? String(args[Number(index)]) : token,
      )
    : value;
}
