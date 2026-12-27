import { tr } from '../../shared/i18n';
import * as fs from 'node:fs/promises';
import JSON5 from 'json5';
import type { Bindings } from '../../shared/shortcuts';
import {
  editorDefaults,
  validEditorSettings,
  type EditorSettings,
} from '../../shared/editor-settings';
import { isDeepStrictEqual } from 'node:util';
import { DocumentError } from '../../shared/contracts';
import { defaultAutosave, isAutosave, type AutosaveSettings } from '../../shared/autosave';
import { writeStateFile } from './atomic-state';
import { validAppearance, type AppearanceSettings } from '../../shared/appearance';

const invalid = () =>
  new DocumentError(
    'CONFIG_INVALID',
    tr('无法读取自动保存设置。请检查用户数据目录中的 config.json5，原文件已保留。'),
  );
const initial =
  '{\n  schema: 1,\n  // 自动保存间隔为 5 至 3600 秒。切换文件时保存可单独设置。\n}\n';

async function readConfig(file: string) {
  let source = initial;
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw invalid();
    const bytes = await fs.readFile(file);
    if (bytes.length > 1024 * 1024) throw invalid();
    source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT')
      throw invalid();
  }
  try {
    const root = JSON5.parse(source) as Record<string, unknown>;
    if (
      !root ||
      typeof root !== 'object' ||
      Array.isArray(root) ||
      root.schema !== 1 ||
      (root.autosave !== undefined && !isAutosave(root.autosave))
    )
      throw invalid();
    return { source, root, settings: root.autosave ?? defaultAutosave };
  } catch {
    throw invalid();
  }
}

// Locate only top-level values. Leave user comments, unknown preferences, and formatting intact.
// JSON5 parses both sides and we verify the semantic change before writing.
function replaceSettings(
  source: string,
  root: Record<string, unknown>,
  settings: AutosaveSettings | AppearanceSettings | Bindings | EditorSettings,
  field: 'autosave' | 'appearance' | 'shortcuts' | 'editor',
) {
  const tokens = source.matchAll(
    /\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/|"(?:\\(?:\r\n|[\s\S])|[^"\\])*"|'(?:\\(?:\r\n|[\s\S])|[^'\\])*'|[{}[\]:,]|[^\s{}[\]:,/"']+|\//g,
  );
  const next = JSON.stringify(settings);
  let depth = 0,
    first = -1,
    start = -1,
    key = '',
    pending = false,
    reading = false,
    output = '';
  for (const match of tokens) {
    const token = match[0],
      pos = match.index;
    if (token.startsWith('/')) continue;
    if (depth === 1) {
      if (token === ':') pending = true;
      else if (token === ',') key = '';
      else if (pending) {
        pending = false;
        if (key === field) {
          if (start !== -1 || token !== '{') throw invalid();
          start = pos;
          reading = true;
        }
      } else if (!key && token !== '}') {
        key = token.startsWith('"') || token.startsWith("'") ? JSON5.parse(token) : token;
      }
    }
    if (token === '{' || token === '[') {
      if (depth === 0) first = pos + 1;
      depth++;
    }
    if (token === '}' || token === ']') {
      depth--;
      if (reading && depth === 1) {
        output = source.slice(0, start) + next + source.slice(pos + 1);
        reading = false;
      }
    }
  }
  if (!output && first >= 0 && root[field] === undefined)
    output = source.slice(0, first) + '\n  ' + field + ': ' + next + ',' + source.slice(first);
  if (
    !output ||
    Buffer.byteLength(output) > 1024 * 1024 ||
    !isDeepStrictEqual(JSON5.parse(output), { ...root, [field]: settings })
  )
    throw invalid();
  return output;
}

export class Preferences {
  private queue = Promise.resolve();
  constructor(private readonly file: string) {}
  async load() {
    await this.queue;
    return (await readConfig(this.file)).settings;
  }
  update(value: unknown) {
    if (!isAutosave(value)) throw new DocumentError('INVALID_ARGUMENT', tr('自动保存设置无效。'));
    return this.save('autosave', { ...value });
  }
  async appearance() {
    await this.queue;
    const { root } = await readConfig(this.file);
    return validAppearance(root.appearance) ? root.appearance : undefined;
  }
  updateAppearance(value: unknown) {
    if (!validAppearance(value)) throw new DocumentError('INVALID_ARGUMENT', tr('外观设置无效。'));
    return this.save('appearance', { ...value, fonts: { ...value.fonts } });
  }
  async shortcuts() {
    await this.queue;
    const { root } = await readConfig(this.file);
    return root.shortcuts === undefined ? {} : root.shortcuts;
  }
  updateShortcuts(value: Bindings) {
    return this.save('shortcuts', value);
  }
  async editor() {
    await this.queue;
    const { root } = await readConfig(this.file);
    const settings = { ...editorDefaults, ...(typeof root.editor === 'object' ? root.editor : {}) };
    return validEditorSettings(settings) ? settings : editorDefaults;
  }
  updateEditor(value: unknown) {
    if (!validEditorSettings(value))
      throw new DocumentError('INVALID_ARGUMENT', tr('编辑器设置无效。'));
    return this.save('editor', { ...value });
  }
  private save<T extends AutosaveSettings | AppearanceSettings | Bindings | EditorSettings>(
    field: 'autosave' | 'appearance' | 'shortcuts' | 'editor',
    settings: T,
  ) {
    const operation = this.queue.then(async () => {
      const { source, root } = await readConfig(this.file);
      const next = replaceSettings(source, root, settings, field);
      if ((await readConfig(this.file)).source !== source)
        throw new DocumentError('CONFIG_CHANGED', tr('设置文件刚被修改，请重试。'));
      await writeStateFile(this.file, next);
      return settings;
    });
    this.queue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }
}
