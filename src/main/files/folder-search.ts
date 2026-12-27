import { tr } from '../../shared/i18n';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { DocumentError } from '../../shared/contracts';
import type { SearchRequest, SearchPage, SearchRow } from '../../shared/folder-search';
import { validateFolderReference, type FolderService } from './folders';
import type { FileService } from './file-service';

type Start = Extract<SearchRequest, { action: 'start' }>;
type Tab = Start['tabs'][number];
type Match = SearchRow & { digest: string };
const hash = (line: string) => createHash('sha256').update(line).digest('hex');
function fail(reason = tr('搜索请求无效。')): never {
  throw new DocumentError('SEARCH_FAILED', reason);
}
const single = (value: unknown, max: number) =>
  typeof value === 'string' && value.length <= max && !/[\0\r\n]/u.test(value);
const limit = 16 * 1024 * 1024;
function parse(input: unknown) {
  const r = input as SearchRequest;
  if (!r || !single(r.id, 128) || !r.id || !single(r.rootId, 128) || !r.rootId) fail();
  switch (r.action) {
    case 'start': {
      if (
        !single(r.query, 512) ||
        !r.query ||
        typeof r.regex !== 'boolean' ||
        typeof r.sensitive !== 'boolean' ||
        !Array.isArray(r.tabs) ||
        r.tabs.length > 512
      )
        fail();
      let size = 0;
      for (const t of r.tabs)
        if (
          !t ||
          !single(t.id, 128) ||
          !Number.isSafeInteger(t.revision) ||
          typeof t.text !== 'string' ||
          t.text.length > limit ||
          (size += t.text.length) > limit * 4
        )
          fail(tr('打开的文档过大，请缩小搜索范围。'));
      break;
    }
    case 'page':
      if (!Number.isSafeInteger(r.offset) || r.offset < 0) fail();
      break;
    case 'cancel':
      break;
    case 'preview':
    case 'apply':
      if (!single(r.file, 32768) || !single(r.replacement, 4096)) fail();
      break;
    default:
      fail();
  }
  return r;
}

class Job {
  readonly started = performance.now();
  rows: Match[] = [];
  groups = new Map<string, Match[]>();
  plans = new Map<string, { version: string; replacement: string }>();
  status: SearchPage['status'] = 'running';
  message = '';
  firstMs?: number;
  elapsedMs = 0;
  child?: ChildProcess;
  fallback = false;
  constructor(
    readonly id: string,
    readonly rootId: string,
    readonly root: string,
  ) {}
  page(offset: number): SearchPage {
    return {
      rows: this.rows
        .slice(offset, offset + 80)
        .map(({ file, line, from, to, excerpt, tab, revision }) => ({
          file,
          line,
          from,
          to,
          excerpt,
          tab,
          revision,
        })),
      total: this.rows.length,
      status: this.status,
      message: this.message,
      firstMs: this.firstMs,
      elapsedMs: this.elapsedMs || performance.now() - this.started,
      fallback: this.fallback,
    };
  }
  stop(status: SearchPage['status'], message = '') {
    this.status = status;
    this.message = message;
    this.elapsedMs = performance.now() - this.started;
    this.child?.kill();
  }
  add(file: string, line: number, source: string, ranges: [number, number][], tab?: Tab) {
    if (!ranges.length) return;
    validateFolderReference({ rootId: this.rootId, segments: file.split('/') });
    const digest = hash(source);
    const group = this.groups.get(file) ?? [];
    this.groups.set(file, group);
    for (const [from, to] of ranges) {
      if (this.rows.length >= 50000) return this.stop('truncated', tr('已达到 50000 处上限'));
      if (from < 0 || from > to || to > source.length) fail();
      this.firstMs ??= performance.now() - this.started;
      const hit = {
        file,
        line,
        from,
        to,
        digest,
        tab: tab?.id,
        revision: tab?.revision,
        // Copy the short excerpt so it cannot pin a multi-megabyte source string.
        excerpt: Buffer.from(source.slice(Math.max(0, from - 35), from + 90), 'utf16le').toString(
          'utf16le',
        ),
      };
      group.push(hit);
      this.rows.push(hit);
    }
  }
}
function replace(raw: string, hits: Match[], replacement: string) {
  const parts = raw.split(/(\r\n|\n|\r)/u);
  let delta = 0;
  for (let i = 0; i < hits.length;) {
    const index = 2 * (hits[i].line - 1),
      source = parts[index];
    if (source === undefined || hash(source) !== hits[i].digest)
      fail(tr('匹配行已改变，请重新搜索。'));
    let pos = 0;
    const output: string[] = [];
    do {
      const h = hits[i++];
      if (h.from < pos) fail();
      delta += replacement.length - (h.to - h.from);
      if (raw.length + delta > limit) fail(tr('替换结果过大。'));
      output.push(source.slice(pos, h.from), replacement);
      pos = h.to;
    } while (i < hits.length && hits[i].line === index / 2 + 1);
    output.push(source.slice(pos));
    parts[index] = output.join('');
  }
  return parts.join('');
}

export class FolderSearch {
  private jobs = new Map<number, Job>();
  private pending = new Map<number, string>();
  constructor(
    private folders: FolderService,
    private files: FileService,
    private binary: string,
  ) {}
  cancel(owner: number) {
    this.pending.delete(owner);
    this.jobs.get(owner)?.stop('cancelled');
    this.jobs.delete(owner);
  }
  async request(owner: number, input: unknown) {
    const r = parse(input);
    if (r.action === 'cancel' && this.pending.get(owner) === r.id) this.pending.delete(owner);
    if (r.action === 'start') this.pending.set(owner, r.id);
    const root = await this.folders
      .entry({ rootId: r.rootId, segments: [] }, owner)
      .catch((error) => {
        if (r.action === 'start' && this.pending.get(owner) === r.id) this.pending.delete(owner);
        throw error;
      });
    if (r.action === 'start') {
      if (this.pending.get(owner) !== r.id) fail(tr('搜索已取消。'));
      this.cancel(owner);
      const job = new Job(r.id, r.rootId, root);
      this.jobs.set(owner, job);
      void this.run(owner, job, r).catch((e) => {
        if (job.status === 'running')
          job.stop(
            'error',
            e instanceof DocumentError ? e.message : tr('搜索失败，请检查目录和文件权限。'),
          );
      });
      return job.page(0);
    }
    const job = this.jobs.get(owner);
    const current = () =>
      this.jobs.get(owner) === job &&
      job?.id === r.id &&
      job.rootId === r.rootId &&
      job.root === root;
    if (!job || !current()) fail(tr('搜索已过期，请重新搜索。'));
    if (r.action === 'cancel') this.cancel(owner);
    else if (r.action !== 'page') {
      const hits = job.groups.get(r.file);
      if (job.status !== 'done' || !hits?.length || hits[0].tab) fail();
      const ref = { rootId: r.rootId, segments: r.file.split('/') };
      const target = path.join(root, ...ref.segments);
      const check = async () => {
        if ((await this.folders.entry(ref, owner)) !== target || !current())
          fail(tr('文件已移动或搜索已取消。'));
      };
      const plan = job.plans.get(r.file);
      job.plans.delete(r.file);
      if (r.action === 'apply' && (!plan || plan.replacement !== r.replacement))
        fail(tr('请先预览替换。'));
      const version = await this.files.replaceClosed(
        target,
        check,
        (text) => replace(text, hits, r.replacement),
        r.action === 'apply' ? plan?.version : undefined,
      );
      if (r.action === 'preview') job.plans.set(r.file, { version, replacement: r.replacement });
    }
    return job.page(r.action === 'page' ? r.offset : job.rows.length);
  }
  private async run(owner: number, job: Job, r: Start) {
    const tabs = new Map<string, Tab>();
    for (const tab of r.tabs) {
      const file = this.files.getMetadata(tab.id, owner).path;
      if (!file) continue;
      const relative = path.relative(job.root, file);
      if (path.isAbsolute(relative) || relative.split(path.sep).some((p) => p.startsWith('.')))
        continue;
      tabs.set(relative.split(path.sep).join('/'), tab);
    }
    try {
      await fs.access(this.binary);
    } catch {
      job.fallback = true;
    }
    if (job.fallback && r.regex) fail(tr('缺少 ripgrep，降级搜索仅支持字面量。'));
    const literal = job.fallback
      ? new RegExp(r.query.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&'), r.sensitive ? 'gu' : 'giu')
      : null;
    const scan = (file: string, text: string, tab?: Tab) => {
      if (!literal || text.includes('\0')) return;
      let n = 0;
      for (const line of text.split(/\r\n|\n|\r/u)) {
        n++;
        const ranges: [number, number][] = [];
        for (const m of line.matchAll(literal)) {
          ranges.push([m.index, m.index + m[0].length]);
          if (ranges.length > 50000) break;
        }
        job.add(file, n, line, ranges, tab);
        if (job.status !== 'running') return;
      }
    };
    for (const [file, tab] of tabs) {
      if (job.status !== 'running') return;
      if (literal) scan(file, tab.text, tab);
      else await this.rg(job, r, tabs, file, tab);
    }
    if (job.status !== 'running') return;
    if (literal) {
      const walk = async (directory: string) => {
        for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
          if (job.status !== 'running') return;
          if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
          const full = path.join(directory, entry.name);
          if (entry.isDirectory()) {
            await walk(full);
            continue;
          }
          const file = path.relative(job.root, full).split(path.sep).join('/');
          if (!entry.isFile() || tabs.has(file) || (await fs.stat(full)).size > limit) continue;
          const safe = await this.folders.entry(
            { rootId: r.rootId, segments: file.split('/') },
            owner,
          );
          scan(file, await fs.readFile(safe, 'utf8').then((t) => t.replace(/^\uFEFF/u, '')));
        }
      };
      await walk(job.root);
    } else await this.rg(job, r, tabs);
    if (job.status === 'running') job.stop('done');
  }
  private async rg(job: Job, r: Start, tabs: Map<string, Tab>, file?: string, tab?: Tab) {
    const child = spawn(
      this.binary,
      [
        '--no-config',
        '--no-ignore',
        '--no-follow',
        '--json',
        '--crlf',
        '--max-filesize',
        '16M',
        '--threads',
        '6',
        r.sensitive ? '--case-sensitive' : '--ignore-case',
        ...(r.regex ? [] : ['--fixed-strings']),
        '--regexp',
        r.query,
        '--',
        tab ? '-' : '.',
      ],
      { cwd: job.root, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    job.child = child;
    const end = new Promise<number | null>((resolve) => {
      child.once('error', () => resolve(-1));
      child.once('close', resolve);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(tab?.text);
    let error = '',
      buffer = '';
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      if (error.length < 512) error += chunk;
    });
    child.stdout.setEncoding('utf8');
    for await (const chunk of child.stdout) {
      if (job.status !== 'running') break;
      buffer += chunk;
      if (buffer.length > 4 * 1024 * 1024)
        return job.stop('truncated', tr('单行结果过大，已停止搜索'));
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.type !== 'match') continue;
        const data = event.data;
        if (!file && !data.path.text) fail(tr('路径无法解码。'));
        const name = file ?? path.normalize(data.path.text).split(path.sep).join('/');
        if (!file && tabs.has(name)) continue;
        if (typeof data.lines.text !== 'string') fail(tr('匹配文本不是有效的 UTF-8。'));
        const source: string = data.lines.text.replace(/\r?\n$/u, '');
        if (source.includes('\r')) fail(tr('匹配行含有单独的回车，请在文档内查找。'));
        const bytes = Buffer.from(source);
        let last = 0,
          col = 0;
        const position = (index: number) => {
          col += bytes.toString('utf8', last, index).length;
          last = index;
          return col;
        };
        job.add(
          name,
          data.line_number,
          source,
          data.submatches.map((m: { start: number; end: number }) => [
            position(m.start),
            position(m.end),
          ]),
          tab,
        );
        if (job.status !== 'running') return;
      }
    }
    const code = await end;
    job.child = undefined;
    if (job.status === 'running' && ((code !== 0 && code !== 1) || buffer))
      fail(error.slice(0, 512) || tr('搜索进程异常结束。'));
  }
}
