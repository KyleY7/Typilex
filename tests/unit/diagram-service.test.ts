import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { diagramChannels } from '../../src/shared/diagram-contracts';
import { DiagramRenderer } from '../../src/main/diagram-renderer';

const runtime = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  const handlers = new Map<string, Listener>(),
    listeners = new Map<string, Listener>();
  const windows: FakeWindow[] = [];
  class FakeWindow {
    destroyed = false;
    events = new Map<string, Listener>();
    webContents = {
      mainFrame: { url: '' },
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
    };
    constructor(readonly options: unknown) {
      windows.push(this);
    }
    loadURL(url: string) {
      this.webContents.mainFrame.url = url;
      return Promise.resolve();
    }
    on(name: string, listener: Listener) {
      this.events.set(name, listener);
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
      this.events.get('closed')?.();
    }
  }
  return { windows, handlers, listeners, FakeWindow };
});
vi.mock('electron', () => ({
  app: { isPackaged: true },
  BrowserWindow: runtime.FakeWindow,
  ipcMain: {
    handle: (name: string, listener: (...args: unknown[]) => void) =>
      runtime.handlers.set(name, listener),
    on: (name: string, listener: (...args: unknown[]) => void) =>
      runtime.listeners.set(name, listener),
  },
}));
const flush = async () => {
  for (let index = 0; index < 8; index++) await Promise.resolve();
};
let service: DiagramRenderer;
function windowAt(index = runtime.windows.length - 1) {
  return runtime.windows[index]!;
}
function event(window = windowAt()) {
  return { sender: window.webContents, senderFrame: window.webContents.mainFrame };
}
async function ready() {
  runtime.listeners.get(diagramChannels.ready)!(event());
  await flush();
}
function respond(svg = '<svg><text>Done</text></svg>') {
  const window = windowAt(),
    request = window.webContents.send.mock.lastCall![1] as { id: number };
  runtime.listeners.get(diagramChannels.response)!(event(), {
    id: request.id,
    ok: true,
    svg,
    durationMs: 1,
    cold: true,
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  runtime.windows.length = 0;
  runtime.handlers.clear();
  runtime.listeners.clear();
  service = new DiagramRenderer();
});
afterEach(async () => {
  service.close();
  await flush();
  vi.useRealTimers();
});

describe('isolated diagram service queue', () => {
  it('rejects invalid input before creating a service process', async () => {
    for (const source of [null, {}, '', '  ', 'x'.repeat(50_001)])
      expect(await service.render(source, 1)).toMatchObject({ ok: false });
    expect(runtime.windows).toHaveLength(0);
  });
  it('serializes different requests, deduplicates owners and reports cache hits as warm', async () => {
    const first = service.render('flowchart TD\nA-->B', 1),
      duplicate = service.render('flowchart TD\nA-->B', 2),
      second = service.render('pie\n"A":1', 1);
    expect(duplicate).toBe(first);
    await ready();
    expect(windowAt().webContents.send).toHaveBeenCalledTimes(1);
    respond();
    expect(await first).toMatchObject({ ok: true, cold: true });
    await flush();
    expect(windowAt().webContents.send).toHaveBeenCalledTimes(2);
    respond();
    expect(await second).toMatchObject({ ok: true });
    expect(await service.render('flowchart TD\nA-->B', 3)).toMatchObject({
      ok: true,
      cold: false,
      durationMs: 0,
    });
    expect(windowAt().webContents.send).toHaveBeenCalledTimes(2);
  });
  it('rejects sender, subframe, URL and request-id spoofing before accepting a valid reply', async () => {
    const pending = service.render('flowchart TD\nA-->B', 1);
    await ready();
    const good = event(),
      request = windowAt().webContents.send.mock.lastCall![1] as { id: number },
      listener = runtime.listeners.get(diagramChannels.response)!;
    const response = { id: request.id, ok: true, svg: '<svg/>', durationMs: 1, cold: false };
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    listener({ ...good, sender: {} }, response);
    listener({ ...good, senderFrame: { url: good.senderFrame.url } }, response);
    listener(good, { ...response, id: request.id + 1 });
    const url = good.senderFrame.url;
    good.senderFrame.url = 'myeditor://app/w/other/index.html';
    listener(good, response);
    expect(() => runtime.handlers.get(diagramChannels.bootstrap)!(good)).toThrow('sender rejected');
    good.senderFrame.url = url;
    await flush();
    expect(settled).toBe(false);
    listener(good, response);
    expect(await pending).toMatchObject({ ok: true });
  });
  it('filters raw SVG resources and executable content before returning data', async () => {
    const pending = service.render('flowchart TD\nA-->B', 1);
    await ready();
    respond(
      '<svg><script>BAD</script><image href="https://example.com/bad"/><text>Done</text></svg>',
    );
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(JSON.stringify(result)).toContain('Done');
    expect(JSON.stringify(result)).not.toMatch(/BAD|example\.com|script|image/);
  });
  it('bounds the pending queue without spawning another renderer', async () => {
    const pending = Array.from({ length: 64 }, (_, index) =>
      service.render(`flowchart TD\nA${index}-->B`, 1),
    );
    expect(await service.render('overflow', 1)).toMatchObject({
      ok: false,
      error: expect.stringContaining('队列已满'),
    });
    expect(runtime.windows).toHaveLength(1);
    service.close();
    expect((await Promise.all(pending)).every((result) => !result.ok)).toBe(true);
  });
  it('times out a hung renderer and starts the next job in a fresh process', async () => {
    const first = service.render('hung', 1),
      next = service.render('healthy', 1);
    await ready();
    const old = windowAt();
    await vi.advanceTimersByTimeAsync(8000);
    expect(await first).toMatchObject({ ok: false, error: expect.stringContaining('超时') });
    expect(old.destroyed).toBe(true);
    expect(runtime.windows).toHaveLength(2);
    await ready();
    respond();
    expect(await next).toMatchObject({ ok: true });
    const retry = service.render('hung', 1);
    await flush();
    respond();
    expect(await retry).toMatchObject({ ok: true });
  });
  it('retains shared work until its final owner closes and cancels ownerless queued work', async () => {
    const shared = service.render('shared', 1);
    service.render('shared', 2);
    const orphan = service.render('orphan', 1),
      other = service.render('other', 3);
    await ready();
    const old = windowAt();
    service.release(1);
    expect(await orphan).toMatchObject({ ok: false, error: '文档窗口已关闭' });
    expect(old.destroyed).toBe(false);
    service.release(2);
    expect(await shared).toMatchObject({ ok: false, error: '文档窗口已关闭' });
    expect(old.destroyed).toBe(true);
    await ready();
    respond();
    expect(await other).toMatchObject({ ok: true });
  });
  it('recovers after unexpected process closure without caching the failure', async () => {
    const pending = service.render('retry', 1);
    await ready();
    windowAt().destroy();
    expect(await pending).toMatchObject({ ok: false });
    const retry = service.render('retry', 1);
    await ready();
    respond();
    expect(await retry).toMatchObject({ ok: true });
  });
  it('bounds error replies and rejects malformed output while allowing a later valid retry', async () => {
    const pending = service.render('retry', 1);
    await ready();
    respond('<p>not SVG</p>');
    expect(await pending).toMatchObject({ ok: false });
    const retry = service.render('retry', 1);
    await flush();
    const request = windowAt().webContents.send.mock.lastCall![1] as { id: number };
    runtime.listeners.get(diagramChannels.response)!(event(), {
      id: request.id,
      ok: false,
      error: 'x'.repeat(2000),
    });
    expect(await retry).toEqual({ ok: false, error: 'x'.repeat(500) });
    const valid = service.render('retry', 1);
    await flush();
    respond();
    expect(await valid).toMatchObject({ ok: true });
  });
  it('closes all pending work and permits a later editor to create a new service', async () => {
    const pending = [service.render('first', 1), service.render('second', 1)];
    service.close();
    expect((await Promise.all(pending)).every((result) => !result.ok)).toBe(true);
    await flush();
    const next = service.render('first', 2);
    await ready();
    respond();
    expect(await next).toMatchObject({ ok: true });
  });
});
