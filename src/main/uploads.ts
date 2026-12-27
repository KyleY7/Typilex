import { tr } from '../shared/i18n';
import { spawn } from 'node:child_process';

import { lstat, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { imageName } from './image-import';
import { imageTarget, readLocalImage } from './images';
import { inspectEntry, recheck } from './files/path-actions';
import { DocumentError } from '../shared/contracts';
import type { EditorSettings } from '../shared/editor-settings';
import type { UploadResult } from '../shared/image-contracts';

const base = 'http://127.0.0.1:36677';
function fail(message: string): never {
  throw new DocumentError('UPLOAD', message);
}
export function checkedURL(value: unknown) {
  if (
    typeof value !== 'string' ||
    value.length > 8192 ||
    !/^(?:https?):\/\//i.test(value) ||
    /[\s<>"\\\p{Cc}]/u.test(value)
  )
    return fail(tr('上传程序未返回有效的图片网址。'));
  const url = new URL(value);
  if (url.username || url.password) return fail(tr('返回网址不能包含凭据。'));
  return url.href;
}
async function post(route: string, signal: AbortSignal, body?: string) {
  const response = await fetch(base + route, {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal,
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    fail(tr('本地上传服务返回 HTTP ') + response.status);
  }
  const content: Buffer[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if ((size += value.length) > 65536) fail(tr('上传服务响应过大。'));
      content.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(Buffer.concat(content).toString('utf8'));
}
export async function detectUploader() {
  const live = await post('/heartbeat', AbortSignal.timeout(1500)).then(
    (r) => r.success === true && r.result === 'alive',
    () => false,
  );
  const names: string[] = [];
  for (const name of ['PicGo', 'PicList']) {
    const candidates =
      process.platform === 'win32'
        ? [
            path.join(process.env.LOCALAPPDATA ?? '', 'Programs', name, name + '.exe'),
            path.join(process.env.ProgramFiles ?? '', name, name + '.exe'),
            path.join(process.env.LOCALAPPDATA ?? '', 'Programs', name + '-Core', name + '.exe'),
          ]
        : process.platform === 'darwin'
          ? [
              '/Applications/' + name + '.app',
              path.join(process.env.HOME ?? '', 'Applications', name + '.app'),
            ]
          : ['/usr/bin/' + name.toLowerCase(), '/opt/' + name + '/' + name.toLowerCase()];
    if (
      (
        await Promise.all(
          candidates
            .filter((c) => path.isAbsolute(c))
            .map((c) =>
              stat(c).then(
                () => true,
                () => false,
              ),
            ),
        )
      ).some(Boolean)
    )
      names.push(name);
  }
  return { live, names };
}
export function commandArgs(s: string) {
  let args: unknown;
  try {
    args = JSON.parse(s);
  } catch {
    fail(tr('上传参数须为 JSON 字符串数组。'));
  }
  if (
    !Array.isArray(args) ||
    args.length > 64 ||
    args.filter((a) => a === '{file}').length !== 1 ||
    args.some((a) => typeof a !== 'string' || a.includes('\0'))
  )
    fail(tr('请将 {file} 单独作为一个参数。'));
  return args as string[];
}
function run(file: string, args: string[], signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(file, args, {
      shell: false,
      windowsHide: true,
      cwd: path.dirname(file),
      stdio: ['ignore', 'pipe', 'ignore'],
      signal,
    });
    const chunks: Buffer[] = [];
    let length = 0;
    child.on('error', reject);
    child.stdout.on('data', (bytes: Buffer) => {
      if ((length += bytes.length) > 65536) {
        child.kill();
        reject(Error(tr('上传程序输出过大。')));
      } else chunks.push(bytes);
    });
    child.on('close', (code) =>
      code === 0
        ? resolve(Buffer.concat(chunks).toString('utf8').trim())
        : reject(Error(tr('上传程序退出码 ') + code)),
    );
  });
}
async function upload(file: string, settings: EditorSettings, signal: AbortSignal) {
  if (settings.uploader === 'command') {
    const args = commandArgs(settings.uploadArgs).map((a) => (a === '{file}' ? file : a));
    return checkedURL(await run(settings.uploadProgram, args, signal));
  }
  const result = await post('/upload', signal, JSON.stringify({ list: [file] }));
  if (result.success !== true || !Array.isArray(result.result) || result.result.length !== 1)
    fail(tr('PicGo 未返回与图片一一对应的结果。'));
  return checkedURL(result.result[0]);
}
function hash(data: string) {
  return createHash('sha256').update(data).digest('hex');
}
export async function uploadBatch(
  sources: unknown,
  doc: string | null,
  settings: EditorSettings,
  signal: AbortSignal,
  confirm: (detail: string) => Promise<boolean>,
  progress: (done: number, total: number) => void,
  current: () => boolean,
): Promise<UploadResult> {
  if (
    !Array.isArray(sources) ||
    !sources.length ||
    sources.length > 256 ||
    sources.some((s) => typeof s !== 'string' || s.length > 16384)
  )
    fail(tr('每次可上传 1 到 256 张本地图片。'));
  const program = settings.uploadProgram;
  let destination = base + '/upload';
  if (settings.uploader === 'command') {
    if (
      !path.isAbsolute(program) ||
      /^[/\\]{2}/.test(program) ||
      (process.platform === 'win32' && !/\.exe$/i.test(program)) ||
      !(await lstat(program)).isFile()
    )
      fail(tr('请指定本地上传程序的绝对路径。'));
    commandArgs(settings.uploadArgs);
    destination = program + ' ' + settings.uploadArgs;
  }
  const urls: (string | null)[] = sources.map(() => null),
    errors: string[] = [];
  const jobs = new Map<string, number[]>();
  for (const [index, source] of sources.entries()) {
    try {
      const target = imageTarget(source, doc);
      if (target.kind !== 'local' || !imageName(target.path) || target.path === doc)
        fail(tr('仅支持本地图片。'));
      const file = target.path;
      const group = jobs.get(file) ?? [];
      group.push(index);
      jobs.set(file, group);
    } catch (error) {
      errors.push(String(error));
    }
  }
  if (!jobs.size) fail(tr('没有可以上传的本地图片。'));
  if (!(await confirm(destination + '\n\n' + [...jobs.keys()].join('\n'))))
    return { cancelled: true, urls, errors };
  let done = 0;
  for (const [file, indices] of jobs) {
    if (signal.aborted || !current()) return { cancelled: true, urls, errors };
    try {
      const entry = await inspectEntry(file);
      const digest = hash((await readLocalImage(file)).data);
      await recheck(entry);
      const url = await upload(
        file,
        settings,
        AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      );
      await recheck(entry);
      if (digest !== hash((await readLocalImage(file)).data)) fail(tr('上传期间图片已变化。'));
      for (const i of indices) urls[i] = url;
    } catch (err) {
      errors.push(path.basename(file) + ' · ' + String(err).slice(0, 150));
    }
    progress(++done, jobs.size);
  }
  return { cancelled: signal.aborted || !current(), urls, errors };
}
