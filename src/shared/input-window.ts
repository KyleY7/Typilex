/** A bounded shared input window; CodeMirror retains ownership of the whole document. */
export interface InputText {
  readonly length: number;
  sliceString(from: number, to: number): string;
}

export function boundedInputWindow(doc: InputText, head: number): { from: number; to: number } {
  const low = Math.max(0, head - 129),
    high = Math.min(doc.length, head + 129);
  const text = doc.sliceString(low, high),
    middle = head - low;
  const beforeBreak = middle ? text.lastIndexOf('\n', middle - 1) : -1;
  const afterBreak = text.indexOf('\n', middle);
  let from = Math.max(head - 128, low + beforeBreak + 1);
  let to = Math.min(head + 128, afterBreak < 0 ? high : low + afterBreak);
  const isHigh = (value: number) => value >= 0xd800 && value <= 0xdbff;
  const isLow = (value: number) => value >= 0xdc00 && value <= 0xdfff;
  if (from > low && isLow(text.charCodeAt(from - low)) && isHigh(text.charCodeAt(from - low - 1)))
    from--;
  if (to < high && isLow(text.charCodeAt(to - low)) && isHigh(text.charCodeAt(to - low - 1))) to++;
  return { from, to };
}
