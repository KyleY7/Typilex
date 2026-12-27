import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readNativeTrace } from '../performance/native-trace';

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'typilex-native-trace-'));
  vi.stubEnv('PERFETTO_TRACE_PROCESSOR', '');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

it('reads original JSON with exact 64-bit IDs, unchanged events and a hash of the raw bytes', async () => {
  const raw =
    '{"traceEvents":[{"name":"EventLatency","ph":"X","ts":100,"dur":12000,"args":{"event_latency_id":18446744073709551615}}]}';
  const file = join(directory, 'legacy.json'),
    output = join(directory, 'unused.json');
  await writeFile(file, raw);
  const trace = await readNativeTrace(file, output);
  expect(trace.traceEvents).toEqual([
    {
      name: 'EventLatency',
      ph: 'X',
      ts: 100,
      dur: 12000,
      args: { event_latency_id: '18446744073709551615' },
    },
  ]);
  expect(trace.conversion).toEqual({
    format: 'json',
    rawPath: file,
    rawSha256: createHash('sha256').update(raw).digest('hex'),
  });
  await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(file, 'utf8')).toBe(raw);
});

it('rejects empty raw and empty converted event data instead of reporting a successful run', async () => {
  const file = join(directory, 'empty.trace'),
    output = join(directory, 'unused.json');
  await writeFile(file, '');
  await expect(readNativeTrace(file, output)).rejects.toThrow('Empty native trace');
  await writeFile(file, '{"traceEvents":[]}');
  await expect(readNativeTrace(file, output)).rejects.toThrow('no events');
});

it('rejects JSON without the actual Chromium event collection', async () => {
  const file = join(directory, 'malformed.json');
  await writeFile(file, '{"events":[]}');
  await expect(readNativeTrace(file, join(directory, 'unused.json'))).rejects.toThrow(
    'traceEvents array missing',
  );
});

it('requires an explicitly configured reviewed processor for protobuf input', async () => {
  const file = join(directory, 'native.pftrace');
  await writeFile(file, Buffer.from([10, 0]));
  await expect(readNativeTrace(file, join(directory, 'unused.json'))).rejects.toThrow(
    'requires PERFETTO_TRACE_PROCESSOR',
  );
});

it('does not execute a processor whose bytes differ from the official reviewed distribution', async () => {
  const file = join(directory, 'native.pftrace'),
    processor = join(directory, 'unknown.exe');
  await writeFile(file, Buffer.from([10, 0]));
  await writeFile(processor, 'untrusted processor fixture');
  await expect(readNativeTrace(file, join(directory, 'unused.json'), processor)).rejects.toThrow(
    'Unreviewed Perfetto',
  );
});
