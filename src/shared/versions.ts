import type { LineEnding, NewlineEntry } from './contracts';

export interface VersionRequest {
  id: string;
  versionId: string;
  encoding?: string;
}
export const versionEncodings = [
  'UTF-8',
  'GB18030',
  'GBK',
  'UTF-16LE',
  'UTF-16BE',
  'windows-1252',
  'ISO-8859-1',
];

export interface VersionEntry {
  id: string;
  timestamp: number;
  bytes: number;
  encoding: string | null;
  digest: string;
}
export interface VersionList {
  entries: VersionEntry[];
  invalid: number;
}

export interface VersionPreview {
  entry: VersionEntry;
  text: string;
  encoding: string;
  bom: boolean;
  newlines: NewlineEntry[];
  defaultLineEnding: LineEnding;
  warnings: string[];
}
