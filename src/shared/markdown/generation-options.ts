export interface GenerationOptions {
  headingStyle: 'atx' | 'setext';
  bulletMarker: '-' | '*';
  orderedStyle: 'increment' | 'one';
}
export const paragraphActions = [
  ['paragraph.text', '正文', 'Mod-0', 'CmdOrCtrl+0'],
  ['paragraph.h1', '一级标题', 'Mod-1', 'CmdOrCtrl+1'],
  ['paragraph.h2', '二级标题', 'Mod-2', 'CmdOrCtrl+2'],
  ['paragraph.h3', '三级标题', 'Mod-3', 'CmdOrCtrl+3'],
  ['paragraph.h4', '四级标题', 'Mod-4', 'CmdOrCtrl+4'],
  ['paragraph.h5', '五级标题', 'Mod-5', 'CmdOrCtrl+5'],
  ['paragraph.h6', '六级标题', 'Mod-6', 'CmdOrCtrl+6'],
  ['paragraph.bullet', '无序列表', 'Mod-Shift-8', 'CmdOrCtrl+Shift+8'],
  ['paragraph.ordered', '有序列表', 'Mod-Shift-7', 'CmdOrCtrl+Shift+7'],
  ['paragraph.task', '任务列表', 'Mod-Shift-9', 'CmdOrCtrl+Shift+9'],
] as const;
export type ParagraphCommand = (typeof paragraphActions)[number][0];
export const isParagraphCommand = (value: string): value is ParagraphCommand =>
  paragraphActions.some((action) => action[0] === value);
export const generationChoices = {
  headingStyle: [
    ['atx', 'ATX（# 标题）'],
    ['setext', '下划线式（仅 H1/H2）'],
  ],
  bulletMarker: [
    ['-', '-'],
    ['*', '*'],
  ],
  orderedStyle: [
    ['increment', '递增编号'],
    ['one', '全部使用 1.'],
  ],
} as const;
export const defaultGenerationOptions: Readonly<GenerationOptions> = Object.freeze({
  headingStyle: 'atx',
  bulletMarker: '-',
  orderedStyle: 'increment',
});
export function updateGenerationOptions(
  previous: Readonly<GenerationOptions>,
  patch: Partial<GenerationOptions>,
): Readonly<GenerationOptions> {
  const next = { ...previous };
  let changed = false;
  for (const key of Object.keys(generationChoices) as Array<keyof GenerationOptions>) {
    const value = patch[key];
    if (
      Object.hasOwn(patch, key) &&
      generationChoices[key].some((choice) => choice[0] === value) &&
      value !== previous[key]
    ) {
      Object.assign(next, { [key]: value });
      changed = true;
    }
  }
  return changed ? Object.freeze(next) : previous;
}
