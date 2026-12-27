import { tr } from '../../../shared/i18n';
import { mathKey, type MathRequest, type MathResult } from '../../../shared/markdown/math-render';
export interface MathWorker {
  postMessage(message: { id: number; request: MathRequest }): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<{ id: number; result: MathResult }>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}
interface Job {
  id: number;
  key: string;
  request: MathRequest;
  resolve: (result: MathResult) => void;
  promise: Promise<MathResult>;
}
/** One selected engine and one bounded sequential worker per live editor view. */
export class MathRenderer {
  private worker?: MathWorker;
  private active?: Job;
  private timer?: ReturnType<typeof setTimeout>;
  private serial = 0;
  private stopped = false;
  private engine?: MathRequest['engine'];
  private jobs = new Map<string, Job>();
  private cache = new Map<string, { result: MathResult; size: number }>();
  private size = 0;
  constructor(
    private factory: () => MathWorker = () =>
      new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
    private timeout = 8000,
  ) {}
  request(request: MathRequest): Promise<MathResult> {
    if (this.stopped) return Promise.resolve({ ok: false, error: tr('公式视图已关闭') });
    if (this.engine && this.engine !== request.engine) this.reset();
    this.engine = request.engine;
    const key = mathKey(request),
      cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return Promise.resolve(cached.result);
    }
    const pending = this.jobs.get(key);
    if (pending) return pending.promise;
    if (this.jobs.size >= 128)
      return Promise.resolve({ ok: false, error: tr('公式队列已满，请稍后重试') });
    let resolve!: Job['resolve'];
    const promise = new Promise<MathResult>((done) => {
      resolve = done;
    });
    const job = { id: ++this.serial, key, request, resolve, promise };
    this.jobs.set(key, job);
    this.next();
    return promise;
  }
  private next(): void {
    if (this.stopped || this.active) return;
    const job = this.jobs.values().next().value;
    if (!job) return;
    this.active = job;
    try {
      if (!this.worker) {
        const worker = (this.worker = this.factory());
        worker.onmessage = (event) => {
          if (worker === this.worker && event.data.id === this.active?.id)
            this.finish(event.data.result);
        };
        worker.onerror = (event) => {
          event.preventDefault?.();
          if (worker === this.worker) this.fail(tr('公式引擎未能启动'));
        };
      }
      this.timer = setTimeout(() => this.fail(tr('公式处理超时，请简化公式后重试')), this.timeout);
      this.worker.postMessage({ id: job.id, request: job.request });
    } catch {
      this.fail(tr('公式引擎未能启动'));
    }
  }
  /** Scrolling or source focus must not leave a backlog of invisible formulas. */
  retain(keys: ReadonlySet<string>): void {
    for (const [key, job] of this.jobs)
      if (job !== this.active && !keys.has(key)) {
        this.jobs.delete(key);
        job.resolve({ ok: false, error: tr('公式已离开当前视图') });
      }
  }
  private fail(error: string): void {
    this.worker?.terminate();
    this.worker = undefined;
    this.finish({ ok: false, error });
  }
  private finish(result: MathResult): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const job = this.active;
    if (!job) return;
    this.active = undefined;
    this.jobs.delete(job.key);
    const size = JSON.stringify(result).length + job.key.length;
    if (size <= 8_000_000) {
      this.cache.set(job.key, { result, size });
      this.size += size;
      while (this.cache.size > 128 || this.size > 8_000_000) {
        const first = this.cache.entries().next().value!;
        this.cache.delete(first[0]);
        this.size -= first[1].size;
      }
    }
    job.resolve(result);
    this.next();
  }
  private reset(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.worker?.terminate();
    this.worker = undefined;
    this.active = undefined;
    for (const job of this.jobs.values()) job.resolve({ ok: false, error: tr('公式引擎已切换') });
    this.jobs.clear();
    this.cache.clear();
    this.size = 0;
  }
  destroy(): void {
    this.stopped = true;
    this.reset();
  }
}
