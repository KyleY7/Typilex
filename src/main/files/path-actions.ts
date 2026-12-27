import { tr } from '../../shared/i18n';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { DocumentError } from '../../shared/contracts';
import type { PathCommand, PathTarget, PathAction } from '../../shared/path-actions';
import { validateFolderReference } from './folders';

function invalid(): never {
  throw new DocumentError('INVALID_PATH_ACTION', tr('请检查文件名、所选位置和操作类型。'));
}

export function validateTarget(value: unknown): PathTarget {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1
  )
    invalid();
  if ('entry' in value) return { entry: validateFolderReference(value.entry) };
  if (
    'documentId' in value &&
    typeof value.documentId === 'string' &&
    value.documentId.length > 0 &&
    value.documentId.length <= 128
  )
    return { documentId: value.documentId };
  return invalid();
}
export function validateLeaf(name: unknown): string {
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 255 ||
    /[<>:"/\\|?*]/u.test(name) ||
    /[. ]$/u.test(name) ||
    [...name].some((c) => c.charCodeAt(0) < 32) ||
    /^(con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/iu.test(name)
  )
    invalid();
  return name;
}
export function validateCommand(value: unknown): PathCommand {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !['action', 'target', 'name'].includes(k))
  )
    invalid();
  const { action, target: input, name } = value as PathCommand;
  if (!['newFile', 'newFolder', 'rename', 'move', 'trash', 'reveal', 'copyPath'].includes(action))
    invalid();
  const target = validateTarget(input);
  const create = action === 'newFile' || action === 'newFolder';
  if ('documentId' in target && !['rename', 'move', 'reveal', 'copyPath'].includes(action))
    invalid();
  if (
    'entry' in target &&
    !target.entry.segments.length &&
    ['rename', 'move', 'trash'].includes(action)
  )
    invalid();
  if (create || action === 'rename') return { action, target, name: validateLeaf(name) };
  if (name !== undefined) invalid();
  return { action, target };
}
export function withinPath(root: string, file: string) {
  return file === root || file.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
}
export function remap(file: string, from: string, to: string) {
  return file === from ? to : path.join(to, path.relative(from, file));
}
export async function inspectEntry(file: string) {
  const stat = await fs.lstat(file, { bigint: true });
  if (
    stat.isSymbolicLink() ||
    (!stat.isDirectory() && !stat.isFile()) ||
    (await fs.realpath(file)) !== file
  )
    throw new DocumentError('UNSAFE_PATH', tr('路径包含链接或已发生变化，请刷新后重试。'));
  return { file, directory: stat.isDirectory(), identity: stat.dev + ':' + stat.ino };
}
export type EntryInfo = Awaited<ReturnType<typeof inspectEntry>>;
export async function recheck(entry: EntryInfo) {
  const current = await inspectEntry(entry.file);
  if (current.identity !== entry.identity || current.directory !== entry.directory)
    throw new DocumentError('STALE_PATH', tr('所选项目已被替换。'));
}
export async function createEntry(
  directory: EntryInfo,
  name: string,
  action: Extract<PathAction, 'newFile' | 'newFolder'>,
) {
  if (!directory.directory) invalid();
  const file = path.join(directory.file, validateLeaf(name));
  await recheck(directory);
  try {
    if (action === 'newFolder') await fs.mkdir(file);
    else {
      const handle = await fs.open(file, 'wx', 0o666);
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    return file;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
      throw new DocumentError('PATH_EXISTS', tr('已经有同名项目，请换一个名称。'));
    throw new DocumentError('CREATE_FAILED', tr('创建失败，请检查目录权限和文件名。'));
  }
}
const run = promisify(execFile);
export async function moveExclusive(
  helper: string,
  source: EntryInfo,
  parent: EntryInfo,
  name: string,
) {
  if (!parent.directory || withinPath(source.file, parent.file)) invalid();
  const to = path.join(parent.file, validateLeaf(name));
  await recheck(source);
  await recheck(parent);
  try {
    await run(helper, ['--move-exclusive', source.file, to], { windowsHide: true });
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : null;
    if (code === 10) throw new DocumentError('PATH_EXISTS', tr('目标已经存在，未覆盖任何文件。'));
    if (code === 11)
      throw new DocumentError('CROSS_VOLUME', tr('不能跨卷原子移动，请使用另存为。'));
    throw new DocumentError('MOVE_FAILED', tr('移动失败，请检查名称、目标位置和权限。'));
  }
}
