import { tr } from '../shared/i18n';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DocumentError } from '../shared/contracts';
import { maxImageBytes, type ImageResource, type ImagePreview } from '../shared/image-contracts';
import { requiredString } from './security';

export type ImageTarget =
  | { kind: 'local'; path: string }
  | { kind: 'remote'; url: string }
  | { kind: 'data'; bytes: Buffer; mime: string };
const mimeTypes = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'image/svg+xml',
]);
function fail(message: string): never {
  throw new DocumentError('IMAGE_UNAVAILABLE', message);
}
function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

/** No renderer-supplied base path: the main process supplies the owned document path. */
export function imageTarget(source: string, documentPath: string | null): ImageTarget {
  if (!source || source.length > maxImageBytes * 1.4 || hasControl(source))
    fail(tr('图片地址为空或无效。'));
  if (/^data:/i.test(source)) {
    const match = /^data:([^;,]+)(;base64)?,([\s\S]*)$/i.exec(source);
    if (!match || !mimeTypes.has(match[1]!.toLowerCase())) fail(tr('不支持此内嵌图片类型。'));
    let bytes: Buffer;
    try {
      if (match[2]) {
        if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(match[3]!))
          fail(tr('图片 Base64 无效。'));
        bytes = Buffer.from(match[3]!, 'base64');
      } else bytes = Buffer.from(decodeURIComponent(match[3]!), 'utf8');
    } catch {
      return fail(tr('内嵌图片编码无效。'));
    }
    if (!bytes.length || bytes.length > maxImageBytes) fail(tr('图片超过 16 MiB 或为空。'));
    return { kind: 'data', bytes, mime: match[1]!.toLowerCase() };
  }
  if (source.length > 16384) fail(tr('图片地址过长。'));
  if (/^https?:/i.test(source)) {
    let url: URL;
    try {
      url = new URL(source);
    } catch {
      return fail(tr('图片网址无效。'));
    }
    if (url.username || url.password) fail(tr('图片地址不能包含登录凭据。'));
    url.hash = '';
    return { kind: 'remote', url: url.href };
  }
  let local: string;
  try {
    if (/^file:/i.test(source)) {
      const url = new URL(source);
      if (url.hostname && url.hostname !== 'localhost') fail(tr('不加载网络共享图片。'));
      local = fileURLToPath(url);
    } else {
      if (
        /^[/\\]{2}/.test(source) ||
        (!/^[A-Za-z]:[/\\]/.test(source) && /^[A-Za-z][\w+.-]*:/.test(source))
      )
        fail(tr('不支持此图片协议。'));
      local = decodeURIComponent(source.split(/[?#]/, 1)[0]!);
    }
  } catch {
    return fail(tr('本地图片路径无效。'));
  }
  if (!local || hasControl(local) || /^[/\\]{2}/.test(local)) fail(tr('本地图片路径无效。'));
  if (!path.isAbsolute(local)) {
    if (!documentPath) fail(tr('请先保存文档，再加载相对路径图片。'));
    local = path.resolve(path.dirname(documentPath!), local);
  }
  return { kind: 'local', path: local };
}

/** Signature validation prevents this image-only bridge from becoming a general file reader. */
export function imageMime(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp';
  if (
    bytes.toString('ascii', 4, 8) === 'ftyp' &&
    /(?:avif|avis)/.test(bytes.toString('ascii', 8, Math.min(bytes.length, 64)))
  )
    return 'image/avif';
  if (bytes[0] === 66 && bytes[1] === 77) return 'image/bmp';
  if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) return 'image/x-icon';
  const prefix = bytes.toString('utf8', 0, Math.min(bytes.length, 65536)).replace(/^\uFEFF/, '');
  if (/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?=[\s/>])/.test(prefix))
    return 'image/svg+xml';
}
export function imageResource(bytes: Buffer, expectedMime?: string): ImageResource {
  if (!bytes.length || bytes.length > maxImageBytes) fail(tr('图片超过 16 MiB 或为空。'));
  const mime = imageMime(bytes);
  if (!mime || (expectedMime && expectedMime !== mime)) fail(tr('文件不是受支持的图片。'));
  return {
    data: `data:${mime};base64,${bytes.toString('base64')}`,
    mime: mime!,
    bytes: bytes.length,
  };
}

async function readLocal(file: string, known?: string) {
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.size > maxImageBytes || !stat.size)
      fail(tr('图片超过 16 MiB 或不是普通文件。'));
    const version = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
    if (known === version) return null;
    const bytes = Buffer.alloc(Number(stat.size));
    let length = 0;
    while (length < bytes.length) {
      const read = await handle.read(bytes, length, bytes.length - length, null);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (
      length !== bytes.length ||
      stat.size !== after.size ||
      stat.mtimeNs !== after.mtimeNs ||
      stat.ctimeNs !== after.ctimeNs
    )
      fail(tr('图片在读取期间发生变化。'));
    const mime = imageMime(bytes);
    if (!mime) fail(tr('文件不是受支持的图片。'));
    return { bytes, mime, version };
  } finally {
    await handle.close();
  }
}

export async function readLocalBytes(file: string): Promise<Buffer> {
  return (await readLocal(file))!.bytes;
}

export async function readLocalImage(file: string): Promise<ImageResource> {
  return imageResource(await readLocalBytes(file));
}

async function localPreview(file: string, known?: string): Promise<ImagePreview> {
  const result = await readLocal(file, known);
  if (!result) return { data: null };
  const { bytes, mime, version } = result;
  // Keep small images and SVG in the isolated data-image path.
  if (bytes.length < 65536 || mime === 'image/svg+xml') return imageResource(bytes);
  return { data: bytes.buffer as ArrayBuffer, mime, bytes: bytes.length, version };
}

export type ImageFetch = (url: string, init: RequestInit) => Promise<Response>;
export async function readRemoteImage(
  source: string,
  fetchImage: ImageFetch,
  signal: AbortSignal,
): Promise<ImageResource> {
  let url = source;
  for (let redirect = 0; redirect <= 5; redirect++) {
    const target = imageTarget(url, null);
    if (target.kind !== 'remote') return fail(tr('图片重定向必须使用 HTTP 或 HTTPS。'));
    const response = await fetchImage(target.url, {
      signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'manual',
      cache: 'no-store',
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) return fail(tr('图片重定向缺少地址。'));
      url = new URL(location, target.url).href;
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return fail(tr('网络图片加载失败。'));
    }
    const length = Number(response.headers.get('content-length'));
    if (length > maxImageBytes) {
      await response.body.cancel();
      return fail(tr('图片超过 16 MiB。'));
    }
    const reader = response.body.getReader(),
      chunks: Buffer[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxImageBytes) return fail(tr('图片超过 16 MiB。'));
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    return imageResource(Buffer.concat(chunks, total));
  }
  return fail(tr('图片重定向过多。'));
}

/** Bounded owner-scoped work; document path and authorization are rechecked after I/O. */
export class ImageLoader {
  private active = new Map<
    number,
    Set<{ id: string; remotePreview: boolean; controller: AbortController }>
  >();
  constructor(
    private readonly metadata: (id: string, owner: number) => { path: string | null },
    private readonly fetchImage: ImageFetch,
  ) {}
  async load(argument: unknown, owner: number): Promise<ImagePreview> {
    if (
      !argument ||
      typeof argument !== 'object' ||
      Array.isArray(argument) ||
      Object.keys(argument).some((key) => !['id', 'source', 'preview', 'known'].includes(key)) ||
      ('preview' in argument && argument.preview !== true) ||
      ('known' in argument &&
        (!('preview' in argument) ||
          typeof argument.known !== 'string' ||
          argument.known.length > 160))
    )
      fail(tr('图片请求无效。'));
    const request = argument as Record<string, unknown>;
    const id = requiredString(request.id, tr('文档标识'), 128),
      source = requiredString(request.source, tr('图片地址'), Math.ceil(maxImageBytes * 1.4)),
      documentPath = this.metadata(id, owner).path,
      target = imageTarget(source, documentPath);
    const active = this.active.get(owner) ?? new Set();
    if (active.size >= 16) return fail(tr('图片请求过多，请稍后重新加载。'));
    this.active.set(owner, active);
    const entry = {
      id,
      remotePreview: request.preview === true && target.kind === 'remote',
      controller: new AbortController(),
    };
    active.add(entry);
    const timeout = setTimeout(() => entry.controller.abort(), 15000);
    try {
      const result =
        target.kind === 'data'
          ? imageResource(target.bytes, target.mime)
          : target.kind === 'local'
            ? await (request.preview
                ? localPreview(target.path, request.known as string | undefined)
                : readLocalImage(target.path))
            : await readRemoteImage(target.url, this.fetchImage, entry.controller.signal);
      if (entry.controller.signal.aborted) return fail(tr('图片加载已取消或超时。'));
      if (this.metadata(id, owner).path !== documentPath)
        return fail(tr('图片所属文档位置已改变。'));
      return result;
    } finally {
      clearTimeout(timeout);
      active.delete(entry);
      if (!active.size) this.active.delete(owner);
    }
  }
  cancelPreviews(owner: number, id: string): void {
    for (const entry of this.active.get(owner) ?? [])
      if (entry.id === id && entry.remotePreview) entry.controller.abort();
  }
  release(owner: number, id?: string): void {
    for (const entry of this.active.get(owner) ?? [])
      if (id === undefined || entry.id === id) entry.controller.abort();
  }
}
