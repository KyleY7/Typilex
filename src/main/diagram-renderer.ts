import { tr } from '../shared/i18n';
import { app, BrowserWindow, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { diagramChannels } from '../shared/diagram-contracts';
import {
  diagramLimits,
  sanitizeDiagram,
  type DiagramResult,
} from '../shared/markdown/diagram-render';
import { isTrustedFrameUrl } from './security';

export interface DiagramResource {
  window: BrowserWindow;
  token: string;
  nonce: string;
  url: string;
}
interface Job {
  id: number;
  source: string;
  owners: Set<number>;
  promise: Promise<DiagramResult>;
  resolve: (result: DiagramResult) => void;
}
/** DOM layout is isolated from every editor, and source is never interpolated into scripts. */
export class DiagramRenderer {
  resource?: DiagramResource;
  private startup?: Promise<void>;
  private readyResolve?: () => void;
  private readyReject?: (error: Error) => void;
  private active?: Job;
  private jobs = new Map<string, Job>();
  private cache = new Map<string, { result: DiagramResult; size: number }>();
  private cacheSize = 0;
  private serial = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private resetting = false;
  constructor() {
    ipcMain.handle(diagramChannels.bootstrap, (event) => {
      this.trusted(event);
      return { nonce: this.resource!.nonce };
    });
    ipcMain.on(diagramChannels.ready, (event) => {
      if (!this.isTrusted(event)) return;
      this.readyResolve?.();
      this.readyResolve = undefined;
      this.readyReject = undefined;
    });
    ipcMain.on(diagramChannels.response, (event, response: unknown) => {
      if (
        !this.isTrusted(event) ||
        !response ||
        typeof response !== 'object' ||
        !('id' in response) ||
        response.id !== this.active?.id
      )
        return;
      if (
        'ok' in response &&
        response.ok === true &&
        'svg' in response &&
        typeof response.svg === 'string' &&
        response.svg.length <= diagramLimits.output &&
        'durationMs' in response &&
        typeof response.durationMs === 'number' &&
        Number.isFinite(response.durationMs) &&
        response.durationMs >= 0 &&
        'cold' in response &&
        typeof response.cold === 'boolean'
      ) {
        try {
          this.finish({
            ok: true,
            svg: sanitizeDiagram(response.svg, 'md_' + randomUUID().replaceAll('-', '') + '_'),
            durationMs: response.durationMs,
            cold: response.cold,
          });
        } catch (error) {
          this.finish({
            ok: false,
            error: error instanceof Error ? error.message : tr('图表 SVG 无效'),
          });
        }
      } else if (
        'ok' in response &&
        response.ok === false &&
        'error' in response &&
        typeof response.error === 'string'
      )
        this.finish({ ok: false, error: response.error.slice(0, 500) });
      else this.finish({ ok: false, error: tr('图表服务返回了无效数据') });
    });
  }
  private isTrusted(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    const resource = this.resource;
    return (
      !!resource &&
      !resource.window.isDestroyed() &&
      event.sender === resource.window.webContents &&
      event.senderFrame === event.sender.mainFrame &&
      !!event.senderFrame &&
      isTrustedFrameUrl(event.senderFrame.url, resource.url)
    );
  }
  private trusted(event: IpcMainInvokeEvent): void {
    if (!this.isTrusted(event)) throw new Error('Diagram service sender rejected');
  }
  render(source: unknown, owner: number): Promise<DiagramResult> {
    if (typeof source !== 'string' || !source.trim() || source.length > diagramLimits.source)
      return Promise.resolve({ ok: false, error: tr('图表源码须为非空文本，最多 50000 个字符') });
    const cached = this.cache.get(source);
    if (cached) {
      this.cache.delete(source);
      this.cache.set(source, cached);
      return Promise.resolve(
        cached.result.ok ? { ...cached.result, durationMs: 0, cold: false } : cached.result,
      );
    }
    const pending = this.jobs.get(source);
    if (pending) {
      pending.owners.add(owner);
      return pending.promise;
    }
    if (this.jobs.size >= 64)
      return Promise.resolve({ ok: false, error: tr('图表队列已满，请稍后重试') });
    let resolve!: Job['resolve'];
    const promise = new Promise<DiagramResult>((done) => {
      resolve = done;
    });
    const job = { id: ++this.serial, source, owners: new Set([owner]), promise, resolve };
    this.jobs.set(source, job);
    this.next();
    return promise;
  }
  private async ensure(): Promise<void> {
    if (this.startup) return this.startup;
    const window = new BrowserWindow({
      show: false,
      width: 1200,
      height: 900,
      focusable: false,
      skipTaskbar: true,
      webPreferences: {
        preload: path.resolve(__dirname, '../preload/index.js'),
        additionalArguments: ['--myeditor-diagram-service'],
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    const token = randomUUID(),
      dev = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
    const resource = (this.resource = {
      window,
      token,
      nonce: randomBytes(24).toString('base64'),
      url: dev
        ? new URL('diagram.html', dev.endsWith('/') ? dev : dev + '/').href
        : `myeditor://diagram/w/${token}/diagram.html`,
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => {
      if (!isTrustedFrameUrl(url, resource.url)) event.preventDefault();
    });
    window.webContents.on('will-attach-webview', (event) => event.preventDefault());
    const failed = () => {
      if (this.resource === resource) {
        this.resetWindow();
        this.finish({ ok: false, error: tr('图表服务已关闭，请重新编辑图表重试') });
      }
    };
    window.on('closed', failed);
    window.webContents.on('render-process-gone', failed);
    const ready = new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.startup = Promise.all([window.loadURL(resource.url), ready]).then(() => undefined);
    return this.startup;
  }
  private next(): void {
    if (this.active || this.resetting) return;
    const job = this.jobs.values().next().value;
    if (!job) return;
    this.active = job;
    this.timer = setTimeout(() => {
      this.resetWindow();
      this.finish({ ok: false, error: tr('图表处理超时，请简化图表后重试') });
    }, 8000);
    void this.ensure()
      .then(() => {
        if (this.active === job && this.resource)
          this.resource.window.webContents.send(diagramChannels.request, {
            id: job.id,
            source: job.source,
          });
      })
      .catch(() => {
        if (this.active === job) {
          this.resetWindow();
          this.finish({ ok: false, error: tr('图表服务未能启动') });
        }
      });
  }
  private finish(result: DiagramResult): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const job = this.active;
    if (!job) return;
    this.active = undefined;
    this.jobs.delete(job.source);
    const size = JSON.stringify(result).length + job.source.length;
    if (result.ok && size <= 8_000_000) {
      this.cache.set(job.source, { result, size });
      this.cacheSize += size;
      while (this.cache.size > 64 || this.cacheSize > 8_000_000) {
        const first = this.cache.entries().next().value!;
        this.cache.delete(first[0]);
        this.cacheSize -= first[1].size;
      }
    }
    job.resolve(result);
    this.next();
  }
  private resetWindow(): void {
    const resource = this.resource;
    this.resource = undefined;
    this.startup = undefined;
    this.readyReject?.(new Error('Diagram service stopped'));
    this.readyReject = undefined;
    this.readyResolve = undefined;
    if (resource && !resource.window.isDestroyed()) resource.window.destroy();
  }
  release(owner: number): void {
    for (const [source, job] of this.jobs) {
      job.owners.delete(owner);
      if (!job.owners.size && job !== this.active) {
        this.jobs.delete(source);
        job.resolve({ ok: false, error: tr('文档窗口已关闭') });
      }
    }
    if (this.active && !this.active.owners.size) {
      this.resetWindow();
      this.finish({ ok: false, error: tr('文档窗口已关闭') });
    }
  }
  close(): void {
    this.resetting = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const job of this.jobs.values()) job.resolve({ ok: false, error: tr('编辑窗口已关闭') });
    this.jobs.clear();
    this.active = undefined;
    this.resetWindow();
    this.cache.clear();
    this.cacheSize = 0;
    this.resetting = false;
  }
}
