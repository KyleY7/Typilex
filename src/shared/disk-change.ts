export type DiskStatus =
  | { kind: 'unchanged' }
  | { kind: 'missing' }
  | { kind: 'changed'; version: string; bytes: number; sameContents: boolean };
export interface DiskRequest {
  id: string;
  baseline: string;
}
export interface AdoptDiskRequest extends DiskRequest {
  version: string;
  encoding?: string;
}
export const reopenEncodings = [
  'UTF-8',
  'UTF-16LE',
  'UTF-16BE',
  'GB18030',
  'GBK',
  'Big5',
  'Shift_JIS',
  'EUC-KR',
  'windows-1252',
  'ISO-8859-1',
  'ASCII',
] as const;
