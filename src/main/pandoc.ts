import { tr } from '../shared/i18n';
import { spawn } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { DocumentError } from '../shared/contracts';
import { validArgs, isPandoc, type PandocFormat } from '../shared/export-contracts';
import { writeStateFile } from './files/atomic-state';

export async function locatePandoc(config: string, envPath = process.env.PATH ?? '') {
  const name = process.platform === 'win32' ? 'pandoc.exe' : 'pandoc';
  const saved = await readFile(config, 'utf8').catch(() => '');
  const candidates = saved
    ? [saved]
    : envPath
        .split(path.delimiter)
        .filter((folder) => path.isAbsolute(folder))
        .map((folder) => path.join(folder, name));
  for (const file of candidates) {
    if (
      path.isAbsolute(file) &&
      path.basename(file).toLowerCase() === name &&
      (await access(file).then(
        () => true,
        () => false,
      ))
    )
      return file;
  }
  throw new DocumentError(
    'PANDOC_MISSING',
    tr('找不到 Pandoc。请安装后在「文件 → 选择 Pandoc 程序」中指定路径。'),
  );
}
export async function configurePandoc(config: string, file: string) {
  if (
    !path.isAbsolute(file) ||
    path.basename(file).toLowerCase() !== (process.platform === 'win32' ? 'pandoc.exe' : 'pandoc')
  )
    throw new DocumentError('INVALID_PANDOC', tr('请选择 Pandoc 主程序。'));
  await checkVersion(file);
  await writeStateFile(config, file);
}
export function runBinary(
  file: string,
  args: string[],
  source = '',
  timeout = 30000,
  signal?: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      windowsHide: true,
      shell: false,
      stdio: 'pipe',
      cwd: path.dirname(file),
      signal,
    });
    const chunks: Buffer[] = [];
    let length = 0,
      stderr = '';
    const stop = (message: string) => {
      child.kill();
      reject(new DocumentError('PANDOC_FAILED', message));
    };
    const timer = setTimeout(() => stop(tr('Pandoc 执行超时。')), timeout);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new DocumentError('PANDOC_FAILED', tr('Pandoc 启动失败或已取消。') + error.message));
    });
    child.stdin.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code !== 'EPIPE') stop(tr('无法向 Pandoc 发送文档。'));
    });
    child.stdout.on('data', (data: Buffer) => {
      length += data.length;
      if (length > 128 * 1024 * 1024) stop(tr('Pandoc 输出超过 128 MiB。'));
      else chunks.push(data);
    });
    child.stderr.on('data', (data) => {
      if (stderr.length < 2048) stderr += String(data).slice(0, 2048);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(chunks));
      else
        reject(new DocumentError('PANDOC_FAILED', tr('Pandoc 转换失败。') + stderr.slice(0, 400)));
    });
    child.stdin.end(source, 'utf8');
  });
}
async function checkVersion(file: string, signal?: AbortSignal) {
  const version = await runBinary(file, ['--version'], '', 5000, signal);
  if (!/^pandoc (?:[3-9]|\d{2,})\./.test(version.toString()))
    throw new DocumentError('PANDOC_VERSION', tr('请选择 Pandoc 3 或更新版本。'));
}
export async function convert(
  file: string,
  format: PandocFormat,
  source: string,
  args: string,
  signal?: AbortSignal,
) {
  if (!isPandoc(format) || !validArgs(args))
    throw new DocumentError('PANDOC_ARGUMENT', tr('不支持的格式或参数。'));
  await checkVersion(file, signal);
  const formats = await runBinary(file, ['--list-output-formats'], '', 5000, signal);
  if (!formats.toString().split(/\s+/).includes(format))
    throw new DocumentError('PANDOC_FORMAT', tr('当前 Pandoc 不支持该格式。'));
  return runBinary(
    file,
    [
      '--sandbox',
      '--from=markdown-raw_html-raw_tex',
      '--to=' + format,
      '--output=-',
      ...args.trim().split(/\s+/).filter(Boolean),
    ],
    source,
    30000,
    signal,
  );
}
