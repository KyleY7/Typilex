import { tr } from './i18n';
import type { AppCommand } from './contracts';
export type Bindings = Record<string, string>;
export interface Binding {
  label: string;
  id: AppCommand;
  original: string;
  key: string;
}
export interface Shortcuts {
  rows: Binding[];
  warning?: string;
}
const supported = /^(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4])|[=,.;/\\-])$/;
export function normalizeKey(input: string) {
  if (!input) return '';
  const parts = input
    .toUpperCase()
    .split('+')
    .map((s) => s.trim());
  const key = parts.pop()!;
  const mod = new Set<string>(
    parts.map((s) =>
      ['CMDORCTRL', 'COMMANDORCONTROL', 'CMD', 'CTRL', 'CONTROL', 'MOD'].includes(s)
        ? 'CmdOrCtrl'
        : s === 'SHIFT'
          ? 'Shift'
          : s === 'ALT'
            ? 'Alt'
            : '',
    ),
  );
  if (
    !supported.test(key) ||
    mod.size !== parts.length ||
    mod.has('') ||
    (!mod.has('CmdOrCtrl') && !/^F\d+$/.test(key))
  )
    throw Error(tr('请使用 Ctrl 加字母、数字或标点，或使用功能键。'));
  return [...['CmdOrCtrl', 'Alt', 'Shift'].filter((k) => mod.has(k)), key].join('+');
}
export function bind(rows: Binding[], input: unknown): Binding[] {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw Error(tr('快捷键配置应为 JSON 对象。'));
  const map = new Map<string, string>();
  for (const [label, value] of Object.entries(input)) {
    const row = rows.find((r) => r.label === label || tr(r.label) === label);
    if (!row || map.has(row.label) || typeof value !== 'string' || value.length > 64)
      throw Error(tr('无法识别快捷键设置「') + label.slice(0, 60) + '」。');
    map.set(row.label, normalizeKey(value));
  }
  const used = new Map([
    ['CmdOrCtrl+C', tr('复制')],
    ['CmdOrCtrl+V', tr('粘贴')],
    ['CmdOrCtrl+Shift+V', tr('粘贴为纯文本')],
    ['CmdOrCtrl+X', tr('剪切')],
    ['CmdOrCtrl+Q', tr('退出')],
    ['CmdOrCtrl+Alt+F4', tr('系统操作')],
    ['Alt+F4', tr('关闭窗口')],
  ]);
  return rows.map((row) => {
    const key = map.get(row.label) ?? row.original;
    if (key) {
      const prior = used.get(key);
      if (prior)
        throw Error(
          tr('快捷键冲突，') +
            key +
            tr(' 同时分配给「') +
            tr(prior) +
            tr('」和「') +
            tr(row.label) +
            '」。',
        );
      used.set(key, row.label);
    }
    return { ...row, key };
  });
}
export function overrides(rows: Binding[]): Bindings {
  return Object.fromEntries(rows.filter((r) => r.key !== r.original).map((r) => [r.label, r.key]));
}
export function keyOf(event: KeyboardEvent, mac: boolean) {
  if (
    (event.ctrlKey && event.metaKey) ||
    (mac && event.ctrlKey) ||
    (!mac && event.metaKey) ||
    event.getModifierState('AltGraph')
  )
    return '';
  const codes: Record<string, string> = {
    Equal: '=',
    Minus: '-',
    Slash: '/',
    Backslash: '\\',
    Comma: ',',
    Period: '.',
    Semicolon: ';',
  };
  const key =
    codes[event.code] ??
    (/^Digit\d$/.test(event.code) ? event.code.slice(-1) : event.key.toUpperCase());
  if (!supported.test(key)) return '';
  return [
    (event.metaKey || event.ctrlKey) && 'CmdOrCtrl',
    event.altKey && 'Alt',
    event.shiftKey && 'Shift',
    key,
  ]
    .filter(Boolean)
    .join('+');
}
