import { afterEach, describe, expect, it, vi } from 'vitest';
import { MathRenderer, type MathWorker } from '../../src/renderer/editor/math/client';
import type { MathRequest, MathResult } from '../../src/shared/markdown/math-render';
const request: MathRequest = { tex: 'x', engine: 'katex', display: false };
const result: MathResult = { ok: true, nodes: ['x'], mathml: '<math><mi>x</mi></math>' };
class Fake implements MathWorker {
  onmessage: MathWorker['onmessage'] = null;
  onerror: MathWorker['onerror'] = null;
  messages: Array<{ id: number; request: MathRequest }> = [];
  stopped = false;
  postMessage(message: { id: number; request: MathRequest }) {
    this.messages.push(message);
  }
  terminate() {
    this.stopped = true;
  }
  answer(value = result, id = this.messages.at(-1)!.id) {
    this.onmessage?.({ data: { id, result: value } } as MessageEvent);
  }
}
afterEach(() => vi.useRealTimers());
describe('bounded formula worker lifecycle', () => {
  it('drops obsolete queued sources without caching cancellation or interrupting active work', async () => {
    const worker = new Fake(),
      client = new MathRenderer(() => worker);
    const active = client.request(request),
      old = client.request({ ...request, tex: 'old' });
    client.retain(new Set());
    expect((await old).ok).toBe(false);
    expect(worker.stopped).toBe(false);
    const again = client.request({ ...request, tex: 'old' });
    worker.answer();
    await active;
    expect(worker.messages).toHaveLength(2);
    worker.answer();
    expect(await again).toBe(result);
    client.destroy();
  });
  it('starts lazily, deduplicates exact sources and serializes different jobs', async () => {
    const worker = new Fake(),
      factory = vi.fn(() => worker),
      client = new MathRenderer(factory);
    expect(factory).not.toHaveBeenCalled();
    const one = client.request(request);
    expect(client.request({ ...request })).toBe(one);
    const two = client.request({ ...request, tex: 'y' });
    expect(worker.messages).toHaveLength(1);
    worker.answer();
    expect(await one).toBe(result);
    expect(worker.messages).toHaveLength(2);
    worker.answer();
    await two;
    expect(await client.request(request)).toBe(result);
    expect(worker.messages).toHaveLength(2);
    client.destroy();
  });
  it('terminates the old engine and rejects late results after switching', async () => {
    const workers: Fake[] = [],
      client = new MathRenderer(() => {
        const worker = new Fake();
        workers.push(worker);
        return worker;
      });
    const one = client.request(request),
      two = client.request({ ...request, engine: 'mathjax' });
    expect(workers[0]!.stopped).toBe(true);
    expect((await one).ok).toBe(false);
    workers[0]!.answer();
    let finished = false;
    void two.then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(finished).toBe(false);
    workers[1]!.answer();
    expect(await two).toBe(result);
    client.destroy();
  });
  it('kills an overlong job and continues the next queued source in a new worker', async () => {
    vi.useFakeTimers();
    const workers: Fake[] = [],
      client = new MathRenderer(() => {
        const worker = new Fake();
        workers.push(worker);
        return worker;
      }, 100);
    const one = client.request(request),
      two = client.request({ ...request, tex: 'y' });
    await vi.advanceTimersByTimeAsync(100);
    expect(workers[0]!.stopped).toBe(true);
    expect(await one).toMatchObject({ ok: false, error: expect.stringContaining('超时') });
    workers[1]!.answer();
    expect(await two).toBe(result);
    client.destroy();
  });
  it('resolves pending work on destroy without accepting future requests', async () => {
    const worker = new Fake(),
      client = new MathRenderer(() => worker),
      one = client.request(request),
      two = client.request({ ...request, tex: 'y' });
    client.destroy();
    expect(worker.stopped).toBe(true);
    expect((await one).ok).toBe(false);
    expect((await two).ok).toBe(false);
    expect((await client.request(request)).ok).toBe(false);
  });
  it('bounds queued work and evicts old output cache entries', async () => {
    const worker = new Fake(),
      client = new MathRenderer(() => worker),
      jobs = Array.from({ length: 128 }, (_, i) => client.request({ ...request, tex: String(i) }));
    expect((await client.request({ ...request, tex: 'overflow' })).ok).toBe(false);
    for (let i = 0; i < 128; i++) worker.answer();
    await Promise.all(jobs);
    const extra = client.request({ ...request, tex: '128' });
    worker.answer();
    await extra;
    const first = client.request({ ...request, tex: '0' });
    expect(worker.messages).toHaveLength(130);
    worker.answer();
    await first;
    client.destroy();
  });
});
