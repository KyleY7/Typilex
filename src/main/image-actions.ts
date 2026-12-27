import { tr } from '../shared/i18n';
import { clipboard, ClipboardItem, dialog, shell, type BrowserWindow } from 'electron';
import path from 'node:path';
import { imageTarget, readLocalImage, imageMime } from './images';
import { inspectEntry, recheck, moveExclusive, validateLeaf } from './files/path-actions';
import { linkToImage, imageName } from './image-import';
import { DocumentError } from '../shared/contracts';
import { maxImageBytes, type ImageAction } from '../shared/image-contracts';
import { requiredString } from './security';

export async function performImageAction(
  window: BrowserWindow,
  input: unknown,
  metadata: (id: string) => string | null,
  helper: string,
  relative: boolean,
) {
  const { id, action, source, png } = (input ?? {}) as ImageAction;
  const doc = metadata(requiredString(id, tr('文档'), 128));
  if (action === 'copy') {
    if (
      !(png instanceof Uint8Array) ||
      !png.length ||
      png.length > maxImageBytes ||
      imageMime(Buffer.from(png)) !== 'image/png'
    )
      throw new DocumentError('INVALID_IMAGE', tr('请等待图片加载完成后再复制。'));
    await clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) }),
    ]);
    return null;
  }
  const target = imageTarget(requiredString(source, tr('图片地址'), 16384), doc);
  if (target.kind !== 'local' || !imageName(target.path) || target.path === doc)
    throw new DocumentError('INVALID_IMAGE', tr('此操作仅适用于本地图片。'));
  const entry = await inspectEntry(target.path);
  if (entry.directory) throw new DocumentError('INVALID_IMAGE', tr('图片不是普通文件。'));
  await readLocalImage(entry.file);
  const verify = async () => {
    await recheck(entry);
    if (metadata(id) !== doc || window.isDestroyed())
      throw new DocumentError('STALE_FILE', tr('文档位置已变化。'));
  };
  await verify();
  if (action === 'reveal') {
    shell.showItemInFolder(entry.file);
    return null;
  }
  if (action === 'trash') {
    const choice = await dialog.showMessageBox(window, {
      type: 'warning',
      message: tr('删除此引用并将图片移到回收站？'),
      detail: entry.file + tr('\n其他引用也会失效。撤销文字编辑不会恢复文件。'),
      buttons: [tr('移到回收站'), tr('取消')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (choice.response !== 0) return null;
    await verify();
    await shell.trashItem(entry.file);
    return { source: null };
  }
  if (action !== 'move' && action !== 'rename')
    throw new DocumentError('INVALID_ARGUMENT', tr('图片操作无效。'));
  const ext = path.extname(entry.file);
  const choice = await dialog.showSaveDialog(window, {
    title: action === 'rename' ? tr('重命名图片') : tr('移动图片到'),
    defaultPath: entry.file,
    filters: [{ name: tr('图片'), extensions: [ext.slice(1)] }],
  });
  if (choice.canceled || !choice.filePath || choice.filePath === entry.file) return null;
  if (
    !path.isAbsolute(choice.filePath) ||
    /^[/\\]{2}/.test(choice.filePath) ||
    path.extname(choice.filePath).toLowerCase() !== ext.toLowerCase()
  )
    throw new DocumentError('INVALID_IMAGE', tr('请选择本地路径并保留原扩展名。'));
  const parent = await inspectEntry(path.dirname(choice.filePath));
  const name = validateLeaf(path.basename(choice.filePath));
  await verify();
  await moveExclusive(helper, entry, parent, name);
  return { source: linkToImage(choice.filePath, doc, relative) };
}
