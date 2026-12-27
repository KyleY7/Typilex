import { tr } from '../../shared/i18n';
import { watch, type FSWatcher } from 'chokidar';
import { DocumentError } from '../../shared/contracts';
import type { DiskRequest, AdoptDiskRequest } from '../../shared/disk-change';
import { reopenEncodings } from '../../shared/disk-change';

export function diskRequest(value: unknown, adopt: true): AdoptDiskRequest;
export function diskRequest(value: unknown, adopt: false): DiskRequest;
export function diskRequest(value: unknown, adopt: boolean) {
  const keys = adopt ? ['id', 'baseline', 'version'] : ['id', 'baseline'];
  if (adopt && value && typeof value === 'object' && 'encoding' in value) {
    if (
      !reopenEncodings.some((e) => e === value.encoding) ||
      !('version' in value && 'baseline' in value && value.version === value.baseline)
    )
      throw new DocumentError('INVALID_ARGUMENT', tr('重新打开的编码或版本无效。'));
    keys.push('encoding');
  }
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => {
      const item = (value as Record<string, unknown>)[key];
      return (
        Object.hasOwn(value, key) &&
        typeof item === 'string' &&
        item.length > 0 &&
        item.length <= 512
      );
    })
  )
    throw new DocumentError('INVALID_ARGUMENT', tr('磁盘版本请求无效。'));
  return value as AdoptDiskRequest;
}

interface Subscription {
  owner: number;
  file: string;
  watcher: FSWatcher;
  debounce?: ReturnType<typeof setTimeout>;
  retry?: ReturnType<typeof setTimeout>;
}

/** Chokidar events are hints. No event can authorize a path or replace an editor buffer. */
export class DocumentWatcher {
  private subscriptions = new Map<string, Subscription>();
  constructor(private readonly hint: (owner: number, id: string) => void) {}
  track(owner: number, id: string, file: string) {
    const old = this.subscriptions.get(id);
    if (old && old.owner === owner && old.file === file) return;
    if (old) this.release(old.owner, id);
    const watcher = watch(file, {
      persistent: true,
      ignoreInitial: true,
      followSymlinks: false,
      depth: 0,
      atomic: 100,
    });
    const sub: Subscription = { owner, file, watcher };
    this.subscriptions.set(id, sub);
    const current = () => this.subscriptions.get(id) === sub;
    const schedule = () => {
      if (!current()) return;
      clearTimeout(sub.debounce);
      sub.debounce = setTimeout(() => {
        if (current()) this.hint(owner, id);
      }, 150);
    };
    watcher.on('all', schedule);
    watcher.once('ready', schedule);
    watcher.on('error', () => {
      if (!current() || sub.retry) return;
      schedule();
      sub.retry = setTimeout(() => {
        if (!current()) return;
        this.release(owner, id);
        this.track(owner, id, file);
      }, 5000);
    });
  }
  refresh(owner: number) {
    for (const [id, sub] of this.subscriptions) if (sub.owner === owner) this.hint(owner, id);
  }
  release(owner: number, id: string) {
    const sub = this.subscriptions.get(id);
    if (!sub || sub.owner !== owner) return;
    this.subscriptions.delete(id);
    clearTimeout(sub.retry);
    clearTimeout(sub.debounce);
    void sub.watcher.close().catch(() => undefined);
  }
  releaseOwner(owner: number) {
    for (const [id, sub] of this.subscriptions) if (sub.owner === owner) this.release(owner, id);
  }
}
