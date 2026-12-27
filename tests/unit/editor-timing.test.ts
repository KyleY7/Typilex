import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
  vi.resetModules();
  performance.clearMeasures();
});
afterEach(() => {
  vi.restoreAllMocks();
  performance.clearMeasures();
});

it('keeps hot-path work independent of unrelated browser measurements', async () => {
  const { measureEditorPhase } = await import('../../src/renderer/editor/editor-timing');
  for (let i = 0; i < 1000; i++) performance.measure(`foreign-${i}`, { start: 0, end: 1 });
  const enumerate = vi.spyOn(performance, 'getEntriesByType');
  for (let i = 0; i < 100; i++) measureEditorPhase('cm.update', 'doc', i, () => i);
  expect(enumerate).not.toHaveBeenCalled();
  enumerate.mockRestore();
  expect(
    performance.getEntriesByType('measure').filter((e) => e.name.startsWith('foreign-')),
  ).toHaveLength(1000);
  const own = performance.getEntriesByType('measure').filter((e) => e.name.startsWith('myeditor:'));
  expect(own).toHaveLength(32);
  expect(own.map((e) => e.name.split(':')[3])).toEqual(
    Array.from({ length: 32 }, (_, i) => String(i + 68)),
  );
});

it('does not remove a measure merely because another producer uses the same prefix', async () => {
  const { measureEditorPhase } = await import('../../src/renderer/editor/editor-timing');
  performance.measure('myeditor:other-producer', { start: 0, end: 1 });
  for (let i = 0; i < 64; i++) measureEditorPhase('state.update', 'doc', i, () => undefined);
  expect(performance.getEntriesByName('myeditor:other-producer')).toHaveLength(1);
  expect(performance.getEntriesByType('measure')).toHaveLength(33);
});

it('preserves operation results, thrown values, phase metadata and duration', async () => {
  const { measureEditorPhase } = await import('../../src/renderer/editor/editor-timing');
  const value = { result: true },
    failure = new Error('operation failed');
  expect(measureEditorPhase('state.update', '中文文档', 3, () => value)).toBe(value);
  expect(() =>
    measureEditorPhase('cm.update', '中文文档', 4, () => {
      throw failure;
    }),
  ).toThrow(failure);
  const records = performance.getEntriesByType('measure') as PerformanceMeasure[];
  expect(records.map((r) => r.detail)).toEqual([
    { phase: 'state.update', documentId: '中文文档', revision: 3 },
    { phase: 'cm.update', documentId: '中文文档', revision: 4 },
  ]);
  expect(records.every((r) => r.duration >= 0)).toBe(true);
});

it('continues with bounded ownership after an external timeline clear', async () => {
  const { measureEditorPhase } = await import('../../src/renderer/editor/editor-timing');
  for (let i = 0; i < 40; i++) measureEditorPhase('cm.update', 'doc', i, () => undefined);
  performance.clearMeasures();
  for (let i = 40; i < 80; i++) measureEditorPhase('cm.update', 'doc', i, () => undefined);
  const records = performance.getEntriesByType('measure');
  expect(records).toHaveLength(32);
  expect(records.map((r) => r.name.split(':')[3])).toEqual(
    Array.from({ length: 32 }, (_, i) => String(i + 48)),
  );
});
