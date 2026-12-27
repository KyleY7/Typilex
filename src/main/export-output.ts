import { tr } from '../shared/i18n';
import { app, dialog, type BrowserWindow } from 'electron';
import { convert, locatePandoc, configurePandoc } from './pandoc';
import path from 'node:path';
import { lstat, rename, realpath } from 'node:fs/promises';
import { renderPage } from './export-page';
import { validPage, isPandoc, validArgs, pandocFormats, labels } from '../shared/export-contracts';
import { DocumentError } from '../shared/contracts';
import type { ExportRequest, ExportResult } from '../shared/export-contracts';
import type { FileService } from './files/file-service';
import { writeStateFile } from './files/atomic-state';
import { requiredString } from './security';

const recent = new WeakMap<
  BrowserWindow,
  { id: string; format: string; file: string; version: string | null }
>();
const config = () => path.join(app.getPath('userData'), 'pandoc-path.txt');
export async function selectPandoc(window: BrowserWindow) {
  const result = await dialog.showOpenDialog(window, {
    title: tr('选择受信任的 Pandoc 主程序'),
    properties: ['openFile'],
  });
  if (result.canceled || !result.filePaths[0]) return;
  const file = result.filePaths[0];
  const answer = await dialog.showMessageBox(window, {
    type: 'warning',
    message: tr('允许 Typilex 使用此程序转换文档？'),
    detail: file,
    buttons: [tr('取消'), tr('信任并验证')],
    defaultId: 0,
    cancelId: 0,
  });
  if (answer.response === 1) await configurePandoc(config(), file);
}
async function version(file: string) {
  try {
    const info = await lstat(file, { bigint: true });
    if (!info.isFile() || info.nlink !== 1n)
      throw new DocumentError('INVALID_TARGET', tr('请选择普通文件，不支持链接。'));
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
export async function exportOutput(
  window: BrowserWindow,
  files: FileService,
  input: unknown,
): Promise<ExportResult> {
  const request = input as Partial<ExportRequest> | null;
  if (
    !request ||
    !Number.isSafeInteger(request.revision) ||
    request.revision! < 0 ||
    !validPage(request.page) ||
    typeof request.format !== 'string' ||
    !Object.hasOwn(labels, request.format) ||
    typeof request.overwrite !== 'boolean' ||
    !validArgs(request.args)
  )
    throw new DocumentError('INVALID_EXPORT', tr('导出请求无效。'));
  const owner = window.webContents.id;
  const id = requiredString(request.id, tr('文档标识'), 128);
  const html = requiredString(request.payload, tr('导出内容'), 100 * 1024 * 1024);
  const current = files.getMetadata(id, owner);
  const check = () => {
    if (
      window.isDestroyed() ||
      files.grant(id, owner).ownershipEpoch !== request.ownershipEpoch ||
      files.getMetadata(id, owner).path !== current.path
    )
      throw new DocumentError('STALE_OWNER', tr('导出期间文档已关闭、移窗或更名。'));
  };
  check();
  const { format, page } = request;
  if (format === 'print') {
    await renderPage(window, html, format, page);
    return { canceled: false, name: tr('打印任务') };
  }
  const ext = isPandoc(format) ? pandocFormats[format] : format === 'plainHtml' ? 'html' : format;
  const extensions = ext === 'html' ? ['html', 'htm'] : [ext];
  const parts = path.parse(current.path ?? current.name);
  const previous = recent.get(window);
  if (request.overwrite && (!previous || previous.format !== format || previous.id !== id))
    throw new DocumentError('NO_TARGET', tr('当前文档没有可覆盖的导出记录，请先另存。'));
  const selected =
    request.overwrite && previous
      ? { canceled: false, filePath: previous.file }
      : await dialog.showSaveDialog(window, {
          title: tr('导出 ') + ext.toUpperCase(),
          defaultPath: path.join(parts.dir, parts.name + '.' + ext),
          filters: [{ name: ext.toUpperCase(), extensions }],
        });
  if (selected.canceled || !selected.filePath) return { canceled: true };
  const file = selected.filePath;
  if (
    !extensions.includes(path.extname(file).slice(1).toLowerCase()) ||
    !path.isAbsolute(file) ||
    path.basename(file).includes(':')
  )
    throw new DocumentError('INVALID_TARGET', tr('请选择 ') + ext.toUpperCase() + tr(' 文件。'));
  const before = await version(file);
  if (request.overwrite && (!before || before !== previous?.version))
    throw new DocumentError('STALE_TARGET', tr('上次导出的文件已改变或移除，请重新选择目标。'));
  if (before !== null) {
    const answer = await dialog.showMessageBox(window, {
      type: 'warning',
      message: tr('确认替换已有文件？'),
      detail: file,
      buttons: [tr('取消'), tr('替换')],
      cancelId: 0,
      defaultId: 0,
    });
    if (answer.response !== 1) return { canceled: true };
  }
  check();
  let contents: string | Buffer | null;
  if (isPandoc(format)) {
    const abort = new AbortController();
    const cancel = () => abort.abort();
    window.once('closed', cancel);
    try {
      contents = await convert(
        await locatePandoc(config()),
        format,
        html,
        request.args,
        abort.signal,
      );
    } finally {
      window.removeListener('closed', cancel);
    }
  } else
    contents =
      format === 'png' || format === 'pdf' ? await renderPage(window, html, format, page) : html;
  if (!contents?.length) throw new DocumentError('EMPTY_OUTPUT', tr('导出文件为空。'));
  await writeStateFile(file, contents, async (tmp, target) => {
    if (before && files.isOpenPath(await realpath(file)))
      throw new DocumentError('INVALID_TARGET', tr('不能覆盖已打开的文档。'));
    if ((await version(target as string)) !== before)
      throw new DocumentError('STALE_TARGET', tr('目标已变化，未覆盖。'));
    check();
    await rename(tmp, target);
  });
  recent.set(window, { id, format, file, version: await version(file).catch(() => null) });
  return { canceled: false, name: path.basename(file) };
}
