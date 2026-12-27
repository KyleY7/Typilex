export const formatActions = [
  ['format.bold', '粗体', 'Mod-b', 'CmdOrCtrl+B', 'B'],
  ['format.italic', '斜体', 'Mod-i', 'CmdOrCtrl+I', 'I'],
  ['format.underline', '下划线', 'Mod-u', 'CmdOrCtrl+U', 'U'],
  ['format.link', '链接', 'Mod-k', 'CmdOrCtrl+K', '链接'],
  ['format.fence', '代码块', 'Mod-Shift-k', 'CmdOrCtrl+Shift+K', '</>'],
  ['format.math', '公式块', 'Mod-Shift-m', 'CmdOrCtrl+Shift+M', '∑'],
  ['format.table', '表格', 'Mod-t', 'CmdOrCtrl+T', '表格'],
] as const;
export type FormatCommand = (typeof formatActions)[number][0];
export const isFormatCommand = (key: string): key is FormatCommand =>
  formatActions.some(([id]) => id === key);
