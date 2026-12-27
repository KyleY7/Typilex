import { describe, expect, it } from 'vitest';
import {
  correlateInputTrace,
  distribution,
  parseTraceJson,
  traceSlices,
  unionMilliseconds,
  type InputSample,
  type TraceEvent,
} from '../performance/trace-analysis';

const input: InputSample = {
  id: 'fixture-0',
  scenario: 'fixture',
  operation: 'insert',
  key: 'x',
  changed: true,
  trustedKeydowns: 1,
  before: { length: 100_000, anchor: 5, head: 5 },
  after: { length: 100_001, anchor: 6, head: 6 },
  jsSpans: [
    { phase: 'state.update', from: 1, to: 2 },
    { phase: 'view.dispatch', from: 0.5, to: 3 },
  ],
};

function trace(): TraceEvent[] {
  return [
    { ph: 'R', ts: 100, name: 'm1.dispatch:fixture-0' },
    { ph: 'R', ts: 500, name: 'm1.keydown:fixture-0' },
    { ph: 'R', ts: 1000, name: 'm1.state:fixture-0' },
    { ph: 'R', ts: 20_000, name: 'm1.settled:fixture-0' },
    {
      ph: 'b',
      ts: 300,
      name: 'EventLatency',
      id2: { global: 'key-1' },
      args: { event_latency: { event_type: 'KEY_PRESSED', event_latency_id: 17 } },
    },
    {
      ph: 'b',
      ts: 1200,
      name: 'SubmitCompositorFrameToPresentationCompositorFrame',
      id2: { global: 'key-1' },
    },
    { ph: 'e', ts: 10_300, id2: { global: 'key-1' } },
    { ph: 'e', ts: 10_300, id2: { global: 'key-1' } },
  ];
}

describe('Chromium input-to-presented-frame trace correlation', () => {
  it.each([
    'atDispatch',
    'atSettled',
    'visibleAtDispatch',
    'visibleAtSettled',
    'lostDuringSample',
  ] as const)('retains a sample but rejects invalid focus/visibility evidence: %s', (field) => {
    const focus = {
      atDispatch: true,
      atSettled: true,
      visibleAtDispatch: true,
      visibleAtSettled: true,
      lostDuringSample: false,
    };
    focus[field] = field === 'lostDuringSample';
    const result = correlateInputTrace(trace(), [{ ...input, focus }]);
    expect(result.samples).toHaveLength(1);
    expect(result.unmatched[0]?.reasons).toContain('input-window-focus-or-visibility-lost');
    expect(result.samples[0]?.eventLatencyMs).toBe(10);
  });
  it('preserves Chromium 64-bit numeric IDs without rounding timestamps', () => {
    const trace = parseTraceJson(
      '{"traceEvents":[{"name":"EventLatency","ph":"X","ts":249242688,"dur":31108,"args":{"event_latency":{"event_latency_id":-7093754732311428123,"display_trace_id":18446744073709551615,"event_type":"KEY_PRESSED"}}}]}',
    );
    expect(trace.traceEvents[0]).toEqual({
      name: 'EventLatency',
      ph: 'X',
      ts: 249242688,
      dur: 31108,
      args: {
        event_latency: {
          event_latency_id: '-7093754732311428123',
          display_trace_id: '18446744073709551615',
          event_type: 'KEY_PRESSED',
        },
      },
    });
    expect(() => parseTraceJson('{"events":[]}')).toThrow('traceEvents array missing');
  });

  it('requires the same native key input and same-track presented-frame stage', () => {
    const result = correlateInputTrace(trace(), [input]);
    expect(result.unmatched).toEqual([]);
    expect(result.samples[0]!.eventLatencyMs).toBe(10);
    expect(result.samples[0]!.jsTransactionDispatchMs).toBe(2.5);
    expect(result.samples[0]!.native?.args).toEqual({
      event_latency: { event_type: 'KEY_PRESSED', event_latency_id: 17 },
    });
  });

  it('does not treat a rAF/Paint/Commit or next arbitrary frame as presentation evidence', () => {
    const events = trace().filter((event) => !event.id2);
    events.push(
      { ph: 'X', ts: 300, dur: 2000, name: 'EventLatency', args: { event: 'KeyPressed' } },
      { ph: 'X', ts: 1300, dur: 1000, name: 'Commit' },
      { ph: 'R', ts: 2200, name: 'requestAnimationFrame' },
      { ph: 'X', ts: 2200, dur: 10, name: 'Paint' },
    );
    const result = correlateInputTrace(events, [input]);
    expect(result.samples[0]!.eventLatencyMs).toBeNull();
    expect(result.unmatched[0]!.reasons).toContain('presentation-stage-count:0');
  });

  it('rejects an unrelated frame on another track', () => {
    const events = trace();
    events[5] = { ...events[5]!, id2: { global: 'other' } };
    events[6] = { ...events[6]!, id2: { global: 'other' } };
    expect(correlateInputTrace(events, [input]).unmatched[0]!.reasons).toContain(
      'presentation-stage-count:0',
    );
  });

  it('preserves ambiguous and missing samples instead of choosing a faster event', () => {
    const events = trace();
    events.push({
      ph: 'X',
      ts: 350,
      dur: 10_000,
      name: 'EventLatency',
      args: { event_type: 'KEY_PRESSED' },
    });
    const result = correlateInputTrace(events, [input, { ...input, id: 'missing' }]);
    expect(result.samples).toHaveLength(2);
    expect(result.unmatched).toHaveLength(2);
    expect(result.unmatched[0]!.reasons).toContain('native-keypress-count:2');
    expect(result.unmatched[1]!.reasons).toContain('dispatch-marker-count:0');
  });

  it('requires changed CM state and a trusted keydown', () => {
    const result = correlateInputTrace(trace(), [{ ...input, changed: false, trustedKeydowns: 0 }]);
    expect(result.unmatched[0]!.reasons).toEqual([
      'document-and-selection-unchanged',
      'trusted-keydown-count:0',
    ]);
  });

  function nativeCompanions(): TraceEvent[] {
    return [
      ...trace(),
      { ph: 'X', ts: 400, dur: 400, name: 'RendererMainProcessing', id2: { global: 'key-1' } },
      {
        ph: 'X',
        ts: 350,
        dur: 5000,
        name: 'EventLatency',
        id2: { global: 'char' },
        args: { event_type: 'KEY_PRESSED' },
      },
      { ph: 'X', ts: 600, dur: 500, name: 'RendererMainProcessing', id2: { global: 'char' } },
      {
        ph: 'X',
        ts: 1200,
        dur: 4150,
        name: 'SubmitCompositorFrameToPresentationCompositorFrame',
        id2: { global: 'char' },
      },
    ];
  }

  it('uses the actual DOM keydown processing interval and retains a faster character companion', () => {
    const result = correlateInputTrace(nativeCompanions(), [input]);
    expect(result.unmatched).toEqual([]);
    expect(result.samples[0]!.eventLatencyMs).toBe(10);
    expect(result.samples[0]!.association).toMatchObject({
      rule: 'renderer-main-processing-contains-trusted-keydown',
      selectedCount: 1,
    });
    expect(result.samples[0]!.association.rawCandidates).toHaveLength(2);
    expect(result.samples[0]!.native?.track).toBe('global:key-1');
  });

  it('still rejects two processing intervals containing the trusted DOM keydown', () => {
    const events = nativeCompanions();
    events[events.length - 2] = { ...events.at(-2)!, ts: 450, dur: 650 };
    expect(correlateInputTrace(events, [input]).unmatched[0]!.reasons).toContain(
      'native-keypress-count:2',
    );
  });

  it('requires explicit processing metadata on every candidate before disambiguating', () => {
    const events = nativeCompanions().filter(
      (event) => !(event.name === 'RendererMainProcessing' && event.id2?.global === 'char'),
    );
    expect(correlateInputTrace(events, [input]).unmatched[0]!.reasons).toContain(
      'native-keypress-count:2',
    );
  });

  it('does not borrow the character companion presentation when the matching key has none', () => {
    const events = nativeCompanions().filter((event) => event.id2?.global !== 'key-1');
    events.push(
      {
        ph: 'X',
        ts: 300,
        dur: 3000,
        name: 'EventLatency',
        id2: { global: 'key-1' },
        args: { event_type: 'KEY_PRESSED' },
      },
      { ph: 'X', ts: 400, dur: 400, name: 'RendererMainProcessing', id2: { global: 'key-1' } },
    );
    const result = correlateInputTrace(events, [input]);
    expect(result.samples[0]!.eventLatencyMs).toBeNull();
    expect(result.unmatched[0]!.reasons).toContain('presentation-stage-count:0');
  });

  it('verifies the exact fixed keyboard operation rather than any changed selection', () => {
    const result = correlateInputTrace(trace(), [
      {
        ...input,
        after: { length: 100_001, anchor: 7, head: 7 },
      },
    ]);
    expect(result.samples[0]!.expectedAfter).toEqual({ length: 100_001, anchor: 6, head: 6 });
    expect(result.unmatched[0]!.reasons).toContain('state-does-not-match-fixed-key-operation');
  });

  it('retains slow frame durations and flags late state changes', () => {
    const events = trace();
    events[2] = { ...events[2]!, ts: 90_000 };
    events[6] = { ...events[6]!, ts: 80_300 };
    events[7] = { ...events[7]!, ts: 80_300 };
    const result = correlateInputTrace(events, [input]);
    expect(result.samples[0]!.eventLatencyMs).toBe(80);
    expect(result.eventLatency.max).toBe(80);
    expect(result.unmatched[0]!.reasons).toContain('state-commit-after-presentation');
  });

  it('parses complete/sync slices and flattened typed args', () => {
    const events = trace().filter((event) => !event.id2);
    events.push(
      {
        ph: 'B',
        ts: 300,
        pid: 2,
        tid: 4,
        name: 'EventLatency',
        args: { 'event_latency.event_type': 'KEY_PRESSED' },
      },
      {
        ph: 'X',
        ts: 1200,
        dur: 9100,
        pid: 2,
        tid: 4,
        name: 'SubmitCompositorFrameToPresentationCompositorFrame',
      },
      { ph: 'E', ts: 10_300, pid: 2, tid: 4 },
    );
    expect(correlateInputTrace(events, [input]).unmatched).toEqual([]);
    expect(traceSlices(events)).toHaveLength(2);
  });

  it('does not double count nested JS transactions or round away the 16ms gate', () => {
    expect(
      unionMilliseconds([
        { from: 1, to: 4 },
        { from: 2, to: 3 },
        { from: 4, to: 5 },
      ]),
    ).toBe(4);
    expect(distribution([1, 16, 3, 4])).toEqual({
      count: 4,
      p50: 3,
      p95: 16,
      max: 16,
      over16ms: 1,
      over50ms: 0,
    });
    expect(() => unionMilliseconds([{ from: 5, to: 4 }])).toThrow('Invalid negative JS span');
  });
});
