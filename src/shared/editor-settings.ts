import type { SidebarPanel } from './contracts';
import type { GenerationOptions } from './markdown/generation-options';
export interface EditorSettings extends GenerationOptions {
  locale: 'zh-CN' | 'zh-TW' | 'en';
  uploader: 'picgo' | 'command';
  uploadProgram: string;
  uploadArgs: string;
  relativeImages: boolean;
  copyImages: boolean;
  imageFolder: string;
  classic: boolean;
  showCount: boolean;
  sidebar: SidebarPanel;
  indent: number;
  reveal: boolean;
  emojiAutomatic: boolean;
  bracketPairs: boolean;
  markdownPairs: boolean;
  listAssist: boolean;
  inlineMath: boolean;
  superscript: boolean;
  subscript: boolean;
  highlight: boolean;
  diagrams: boolean;
  strict: boolean;
  lineNumbers: boolean;
  numbering: boolean;
}
export const editorDefaults: EditorSettings = {
  locale: 'zh-CN',
  uploader: 'picgo',
  uploadProgram: '',
  uploadArgs: '["{file}"]',
  relativeImages: true,
  copyImages: false,
  imageFolder: './assets',
  classic: false,
  showCount: false,
  sidebar: 'documents',
  indent: 2,
  reveal: true,
  emojiAutomatic: true,
  bracketPairs: true,
  markdownPairs: true,
  listAssist: true,
  inlineMath: true,
  superscript: true,
  subscript: true,
  highlight: true,
  diagrams: true,
  strict: true,
  lineNumbers: false,
  numbering: false,
  headingStyle: 'atx',
  bulletMarker: '-',
  orderedStyle: 'increment',
};
const choices: Partial<Record<keyof EditorSettings, readonly unknown[]>> = {
  locale: ['zh-CN', 'zh-TW', 'en'],
  uploader: ['picgo', 'command'],
  sidebar: ['documents', 'files', 'outline', 'search'],
  indent: [2, 4, 8],
  headingStyle: ['atx', 'setext'],
  bulletMarker: ['-', '*'],
  orderedStyle: ['one', 'increment'],
};
export function validEditorSettings(value: unknown): value is EditorSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as EditorSettings;
  const keys = Object.keys(editorDefaults) as (keyof EditorSettings)[];
  return (
    Object.keys(v).length === keys.length &&
    keys.every(
      (k) =>
        Object.hasOwn(v, k) &&
        (k === 'uploadProgram' || k === 'uploadArgs'
          ? typeof v[k] === 'string' && v[k].length <= 4096 && !/\p{Cc}/u.test(v[k])
          : k === 'imageFolder'
            ? typeof v[k] === 'string' &&
              v[k].trim().length > 0 &&
              v[k].length <= 2048 &&
              !/\p{Cc}/u.test(v[k])
            : (choices[k]?.includes(v[k]) ?? typeof v[k] === 'boolean')),
    )
  );
}
