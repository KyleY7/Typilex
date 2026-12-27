export interface TraceEvent {
  name?: string;
  cat?: string;
  ph: string;
  ts: number;
  dur?: number;
  pid?: number;
  tid?: number;
  id?: string | number;
  id2?: { global?: string | number; local?: string | number };
  scope?: string;
  args?: Record<string, unknown>;
}

/** Keep Chromium's 64-bit numeric IDs exact instead of rounding them in JS. */
export function parseTraceJson(json: string): { traceEvents: TraceEvent[] } {
  const parsed: unknown = JSON.parse(
    json,
    (_key: string, value: unknown, context?: { source: string }) => {
      if (typeof value !== 'number' || !Number.isInteger(value) || Number.isSafeInteger(value))
        return value;
      if (!context?.source) throw new Error('JSON source context required for exact trace IDs');
      return context.source;
    },
  );
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !('traceEvents' in parsed) ||
    !Array.isArray(parsed.traceEvents)
  )
    throw new Error('Chromium traceEvents array missing');
  return { traceEvents: parsed.traceEvents as TraceEvent[] };
}

export interface TraceSlice {
  name: string;
  from: number;
  to: number;
  track: string;
  args: Record<string, unknown>;
}

export interface JsSpan {
  phase: 'state.update' | 'view.dispatch';
  from: number;
  to: number;
}

export interface InputSample {
  id: string;
  scenario: string;
  operation: 'insert' | 'delete' | 'navigate';
  key: string;
  changed: boolean;
  trustedKeydowns: number;
  jsSpans: JsSpan[];
  before: SampleState;
  after: SampleState;
  events?: Array<{ type: string; key?: string; trusted: boolean; data?: string | null }>;
  focus?: {
    atDispatch: boolean;
    atSettled: boolean;
    visibleAtDispatch: boolean;
    visibleAtSettled: boolean;
    lostDuringSample?: boolean;
  };
}

interface SampleState {
  length: number;
  anchor: number;
  head: number;
  contextFrom?: number;
  context?: string;
}

const presentationStages = new Set([
  'SubmitCompositorFrameToPresentationCompositorFrame',
  'SubmitUpdateDisplayTreeToPresentationCompositorFrame',
]);

function track(event: TraceEvent): string {
  if (event.id2?.global !== undefined) return `global:${event.id2.global}`;
  if (event.id2?.local !== undefined) return `local:${event.pid}:${event.id2.local}`;
  if (event.id !== undefined) return `async:${event.pid}:${event.cat}:${event.scope}:${event.id}`;
  return `thread:${event.pid}:${event.tid}`;
}

/** Chromium JSON traces may contain complete, sync, or nestable async slices. */
export function traceSlices(events: readonly TraceEvent[]): TraceSlice[] {
  const stacks = new Map<string, TraceEvent[]>();
  const legacy = new Map<string, TraceEvent>();
  const slices: TraceSlice[] = [];
  const ordered = events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.ts - b.event.ts || a.index - b.index);
  for (const { event } of ordered) {
    const key = track(event);
    if (event.ph === 'X' && event.name && event.dur !== undefined) {
      slices.push({
        name: event.name,
        from: event.ts,
        to: event.ts + event.dur,
        track: key,
        args: event.args ?? {},
      });
    } else if (event.ph === 'B' || event.ph === 'b') {
      const stack = stacks.get(key) ?? [];
      stack.push(event);
      stacks.set(key, stack);
    } else if (event.ph === 'E' || event.ph === 'e') {
      const start = stacks.get(key)?.pop();
      if (!start?.name || event.ts < start.ts) continue;
      slices.push({
        name: start.name,
        from: start.ts,
        to: event.ts,
        track: key,
        args: { ...start.args, ...event.args },
      });
    } else if (event.ph === 'S') legacy.set(`${key}:${event.name}`, event);
    else if (event.ph === 'F') {
      const start = legacy.get(`${key}:${event.name}`);
      if (!start?.name || event.ts < start.ts) continue;
      slices.push({
        name: start.name,
        from: start.ts,
        to: event.ts,
        track: key,
        args: { ...start.args, ...event.args },
      });
      legacy.delete(`${key}:${event.name}`);
    }
  }
  return slices.sort((a, b) => a.from - b.from || b.to - a.to);
}

/** Accept explicit typed fields only, including flattened Perfetto field names. */
function argument(record: Record<string, unknown>, field: string): unknown {
  for (const [key, value] of Object.entries(record)) {
    if (key === field || key.endsWith(`.${field}`)) return value;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const nested = argument(value as Record<string, unknown>, field);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

function isKeyPressed(slice: TraceSlice): boolean {
  const value = argument(slice.args, 'event_type') ?? argument(slice.args, 'event');
  return value === 'KEY_PRESSED' || value === 'KeyPressed' || value === 4;
}

export function unionMilliseconds(spans: readonly Pick<JsSpan, 'from' | 'to'>[]): number {
  const sorted = [...spans].sort((a, b) => a.from - b.from || a.to - b.to);
  let total = 0;
  let from = 0;
  let to = 0;
  for (const span of sorted) {
    if (span.to < span.from) throw new Error('Invalid negative JS span');
    if (span.from > to) {
      total += to - from;
      from = span.from;
      to = span.to;
    } else to = Math.max(to, span.to);
  }
  return total + to - from;
}

export function distribution(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: sorted.length ? sorted[Math.ceil(sorted.length * 0.5) - 1]! : null,
    p95: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1]! : null,
    max: sorted.at(-1) ?? null,
    over16ms: sorted.filter((value) => value >= 16).length,
    over50ms: sorted.filter((value) => value > 50).length,
  };
}

export interface CorrelatedSample extends InputSample {
  reasons: string[];
  expectedAfter: InputSample['after'];
  eventLatencyMs: number | null;
  jsTransactionDispatchMs: number;
  association: {
    rule: string;
    rawCandidates: Array<Pick<TraceSlice, 'from' | 'to' | 'track' | 'args'>>;
    selectedCount: number;
  };
  native?: {
    from: number;
    to: number;
    track: string;
    args: Record<string, unknown>;
    presentationStage: TraceSlice;
  };
}

export function correlateInputTrace(events: readonly TraceEvent[], inputs: readonly InputSample[]) {
  const slices = traceSlices(events);
  const native = slices.filter((slice) => slice.name === 'EventLatency');
  const keys = native.filter(isKeyPressed);
  const markers = new Map<string, number[]>();
  for (const event of events) {
    if (!event.name?.startsWith('m1.')) continue;
    const list = markers.get(event.name) ?? [];
    list.push(event.ts);
    markers.set(event.name, list);
  }
  const samples: CorrelatedSample[] = inputs.map((input, index) => {
    const reasons: string[] = [];
    if (
      input.focus &&
      (!input.focus.atDispatch ||
        !input.focus.atSettled ||
        !input.focus.visibleAtDispatch ||
        !input.focus.visibleAtSettled ||
        input.focus.lostDuringSample)
    )
      reasons.push('input-window-focus-or-visibility-lost');
    const positionDelta =
      input.operation === 'insert'
        ? input.key.length
        : input.operation === 'delete' || input.key === 'ArrowLeft'
          ? -1
          : 1;
    const expectedAfter = {
      length:
        input.before.length +
        (input.operation === 'insert' ? input.key.length : input.operation === 'delete' ? -1 : 0),
      anchor: input.before.head + positionDelta,
      head: input.before.head + positionDelta,
      ...(input.before.context !== undefined && input.before.contextFrom !== undefined
        ? {
            contextFrom: input.before.contextFrom,
            context: (() => {
              const offset = input.before.head - input.before.contextFrom!;
              const text = input.before.context!;
              return input.operation === 'insert'
                ? text.slice(0, offset) + input.key + text.slice(offset)
                : input.operation === 'delete'
                  ? text.slice(0, offset - 1) + text.slice(offset)
                  : text;
            })(),
          }
        : {}),
    };
    if (
      input.before.anchor !== input.before.head ||
      input.after.length !== expectedAfter.length ||
      input.after.anchor !== expectedAfter.anchor ||
      input.after.head !== expectedAfter.head ||
      (expectedAfter.context !== undefined &&
        (input.after.contextFrom !== expectedAfter.contextFrom ||
          input.after.context !== expectedAfter.context))
    )
      reasons.push('state-does-not-match-fixed-key-operation');
    if (input.events) {
      const keyEvents = input.events.filter((event) => event.type === 'keydown');
      if (keyEvents.length !== 1 || keyEvents[0]?.key !== input.key || !keyEvents[0]?.trusted)
        reasons.push('keydown-key-does-not-match-fixed-operation');
      if (
        input.operation === 'insert' &&
        input.events.some(
          (event) =>
            event.type === 'input' &&
            event.data !== undefined &&
            event.data !== null &&
            event.data !== input.key,
        )
      )
        reasons.push('input-data-does-not-match-fixed-operation');
    }
    const dispatch = markers.get(`m1.dispatch:${input.id}`) ?? [];
    const keydown = markers.get(`m1.keydown:${input.id}`) ?? [];
    const commits = markers.get(`m1.state:${input.id}`) ?? [];
    const end = markers.get(`m1.settled:${input.id}`) ?? [];
    if (dispatch.length !== 1) reasons.push(`dispatch-marker-count:${dispatch.length}`);
    if (keydown.length !== 1) reasons.push(`keydown-marker-count:${keydown.length}`);
    if (!commits.length) reasons.push('no-observed-state-commit');
    if (end.length !== 1) reasons.push(`settled-marker-count:${end.length}`);
    if (!input.changed) reasons.push('document-and-selection-unchanged');
    if (input.trustedKeydowns !== 1) reasons.push(`trusted-keydown-count:${input.trustedKeydowns}`);
    const candidates = keys.filter(
      (slice) =>
        dispatch[0] !== undefined &&
        keydown[0] !== undefined &&
        end[0] !== undefined &&
        slice.from >= dispatch[0] &&
        slice.from <= keydown[0] &&
        slice.from < end[0] &&
        slice.to >= keydown[0],
    );
    let selected = candidates;
    let associationRule = 'sole-candidate';
    if (candidates.length > 1) {
      // Windows can emit RawKeyDown and Char from one physical key. Their
      // generated timestamps can both precede the DOM keydown; only its actual
      // renderer processing interval establishes which native event owns it.
      const processing = candidates.map((candidate) =>
        slices.filter(
          (slice) =>
            slice.name === 'RendererMainProcessing' &&
            slice.track === candidate.track &&
            slice.from >= candidate.from &&
            slice.to <= candidate.to,
        ),
      );
      if (processing.every((intervals) => intervals.length === 1)) {
        selected = candidates.filter(
          (_candidate, index) =>
            processing[index]![0]!.from <= keydown[0]! && processing[index]![0]!.to >= keydown[0]!,
        );
        associationRule = 'renderer-main-processing-contains-trusted-keydown';
      }
    }
    if (selected.length !== 1) reasons.push(`native-keypress-count:${selected.length}`);
    const candidate = selected.length === 1 ? selected[0] : undefined;
    const stages = candidate
      ? slices.filter(
          (slice) =>
            presentationStages.has(slice.name) &&
            slice.track === candidate.track &&
            slice.from >= candidate.from &&
            slice.to <= candidate.to,
        )
      : [];
    if (candidate && stages.length !== 1) reasons.push(`presentation-stage-count:${stages.length}`);
    const presentationStage = stages.length === 1 ? stages[0] : undefined;
    if (candidate && presentationStage) {
      if (presentationStage.to !== candidate.to)
        reasons.push('presentation-does-not-end-input-slice');
      if (commits.some((commit) => commit > candidate.to))
        reasons.push('state-commit-after-presentation');
      const next = inputs[index + 1];
      const nextDispatch = next ? markers.get(`m1.dispatch:${next.id}`)?.[0] : undefined;
      if (nextDispatch !== undefined && candidate.to > nextDispatch)
        reasons.push('sample-overlaps-next-input');
    }
    return {
      ...input,
      reasons,
      expectedAfter,
      eventLatencyMs:
        candidate && presentationStage ? (candidate.to - candidate.from) / 1000 : null,
      jsTransactionDispatchMs: unionMilliseconds(input.jsSpans),
      association: {
        rule: associationRule,
        rawCandidates: candidates.map(({ from, to, track, args }) => ({ from, to, track, args })),
        selectedCount: selected.length,
      },
      ...(candidate && presentationStage
        ? {
            native: {
              from: candidate.from,
              to: candidate.to,
              track: candidate.track,
              args: candidate.args,
              presentationStage,
            },
          }
        : {}),
    };
  });
  return {
    samples,
    unmatched: samples.filter((sample) => sample.reasons.length > 0),
    eventLatency: distribution(samples.flatMap((sample) => sample.eventLatencyMs ?? [])),
    jsTransactionDispatch: distribution(samples.map((sample) => sample.jsTransactionDispatchMs)),
    worst: [...samples]
      .filter((sample) => sample.eventLatencyMs !== null)
      .sort((a, b) => b.eventLatencyMs! - a.eventLatencyMs!)
      .slice(0, 10),
    nativeFieldExamples: native.slice(0, 4).map((slice) => slice.args),
    counts: {
      rawEvents: events.length,
      completeSlices: slices.length,
      eventLatency: native.length,
      recognizedKeyPressed: keys.length,
    },
  };
}
