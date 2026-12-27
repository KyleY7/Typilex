export interface FormattingOptions {
  strict: boolean;
  preserveSingleNewline: boolean;
  renderHtmlBreaks: boolean;
  firstLineIndent: boolean;
}
export const formattingFeatures = [
  ['strict', '严格模式'],
  ['preserveSingleNewline', '保留段内单换行'],
  ['renderHtmlBreaks', '将 HTML br 显示为换行'],
  ['firstLineIndent', '正文首行缩进'],
] as const;
export const defaultFormattingOptions: Readonly<FormattingOptions> = Object.freeze({
  strict: true,
  preserveSingleNewline: true,
  renderHtmlBreaks: true,
  firstLineIndent: false,
});
export function updateFormattingOptions(
  previous: Readonly<FormattingOptions>,
  patch: Partial<FormattingOptions>,
): Readonly<FormattingOptions> {
  const next = { ...previous };
  let changed = false;
  for (const [key] of formattingFeatures)
    if (
      Object.hasOwn(patch, key) &&
      typeof patch[key] === 'boolean' &&
      patch[key] !== previous[key]
    ) {
      next[key] = patch[key]!;
      changed = true;
    }
  return changed ? Object.freeze(next) : previous;
}
