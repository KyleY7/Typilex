import { tr } from '../shared/i18n';
import path from 'node:path';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { imageMime, readLocalImage } from './images';
import { DocumentError } from '../shared/contracts';
import { maxImageBytes } from '../shared/image-contracts';
import type { EditorSettings } from '../shared/editor-settings';

const types: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/x-icon': 'ico',
  'image/svg+xml': 'svg',
};
export const imageName = (s: string) => /\.(?:jpe?g|png|gif|webp|avif|bmp|ico|svg)$/i.test(s);
export function linkToImage(file: string, doc: string | null, relative: boolean) {
  const rel = relative && doc ? path.relative(path.dirname(doc), file) : '';
  const dest =
    rel && !path.isAbsolute(rel)
      ? rel.split(path.sep).map(encodeURIComponent).join('/')
      : pathToFileURL(file).href;
  return dest.replaceAll('(', '%28').replaceAll(')', '%29');
}
function fail(message: string): never {
  throw new DocumentError('IMAGE_IMPORT', message);
}
type Confirm = (message: string, detail: string) => Promise<boolean>;
function checkPath(file: string) {
  if (
    !file.trim() ||
    file.length > 32768 ||
    /^[\\/]{2}|[\p{Cc}]/u.test(file) ||
    file.replace(/^[a-z]:[\\/]/i, '').includes(':')
  )
    fail(tr('仅支持本地图片路径。'));
}
async function directoryFor(
  doc: string | null,
  folder: string,
  fromYaml: boolean,
  confirm: Confirm,
) {
  checkPath(folder);
  if (!doc && !path.isAbsolute(folder)) fail(tr('请先保存文档，再插入需要复制的图片。'));
  const base = doc ? path.dirname(doc) : '';
  const dir = path.resolve(base, folder);
  const rel = path.relative(base, dir);
  if (
    fromYaml &&
    (!doc || path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep))
  ) {
    if (!(await confirm(tr('文档指定的图片目录位于当前文件夹之外，允许写入吗？'), dir)))
      return null;
  }
  const root = path.parse(dir).root;
  let current = root,
    approved = false;
  for (const part of dir.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = await lstat(current).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
      return null;
    });
    if (!stat) {
      if (!approved && !(await confirm(tr('创建图片文件夹？'), dir))) return null;
      approved = true;
      await mkdir(current);
    } else if (!stat.isDirectory() || stat.isSymbolicLink())
      fail(tr('图片目录不能包含链接或普通文件。'));
  }
  if (path.relative(dir, await realpath(dir))) fail(tr('图片目录已改变。'));
  return dir;
}
async function uniqueWrite(dir: string, name: string, bytes: Buffer) {
  const parsed = path.parse(name);
  for (let i = 0; i < 1000; i++) {
    const file = path.join(dir, parsed.name + (i ? '-' + i : '') + parsed.ext);
    const handle = await open(file, 'wx', 0o600).catch((e) => {
      if (e.code === 'EEXIST') return null;
      throw e;
    });
    if (!handle) continue;
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    return file;
  }
  return fail(tr('同名图片过多，请更换目录。'));
}
export async function importImages(
  sources: (string | Uint8Array)[],
  doc: string | null,
  hint: string,
  settings: EditorSettings,
  confirm: Confirm,
  current: () => boolean,
) {
  if (!sources.length || sources.length > 64) fail(tr('每次最多插入 64 张图片。'));
  const copy = settings.copyImages || !!hint || sources.some((s) => typeof s !== 'string');
  const directory = copy
    ? await directoryFor(doc, hint || settings.imageFolder, !!hint, confirm)
    : null;
  const images: string[] = [],
    warnings: string[] = [];
  if (copy && !directory) return { images, warnings };
  let total = 0;
  for (const source of sources) {
    try {
      if (!current()) fail(tr('文档已切换路径。'));
      let file: string, bytes: Buffer;
      if (typeof source === 'string') {
        checkPath(source);
        if (!path.isAbsolute(source) || !imageName(source) || !(await lstat(source)).isFile())
          fail(tr('请选择本地图片文件。'));
        const data = await readLocalImage(source);
        bytes = Buffer.from(data.data.slice(data.data.indexOf(',') + 1), 'base64');
        file = source;
      } else {
        if (!(source instanceof Uint8Array) || source.byteLength > maxImageBytes)
          fail(tr('剪贴板图片无效或超过 16 MiB。'));
        bytes = Buffer.from(source);
        const ext = types[imageMime(bytes) ?? ''];
        if (!ext || ext === 'svg') fail(tr('请粘贴位图或拖入 SVG 文件。'));
        file = 'image-' + Date.now() + '.' + ext;
      }
      total += bytes.length;
      if (total > 64 * 1024 * 1024) fail(tr('一次插入的图片总大小不能超过 64 MiB。'));
      if (!current()) fail(tr('文档已切换路径。'));
      if (directory && path.dirname(file) !== directory)
        file = await uniqueWrite(directory, path.basename(file), bytes);
      const alt = path.parse(file).name.replace(/[[\]\\*_\x60<>]/g, '\\$&');
      images.push('![' + alt + '](' + linkToImage(file, doc, settings.relativeImages) + ')');
    } catch (error) {
      warnings.push(
        (typeof source === 'string' ? path.basename(source) + ' · ' : '') + String(error),
      );
    }
  }
  return { images, warnings };
}
