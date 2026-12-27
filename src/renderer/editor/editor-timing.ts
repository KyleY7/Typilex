let timingSequence = 0;
const timingNames: string[] = [];

export function measureEditorPhase<T>(
  phase: string,
  id: string,
  revision: number,
  operation: () => T,
): T {
  const start = performance.now();
  try {
    return operation();
  } finally {
    const name = `myeditor:${phase}:${id}:${revision}:${timingSequence++}`;
    performance.measure(name, {
      start,
      end: performance.now(),
      detail: { phase, documentId: id, revision },
    });
    timingNames.push(name);
    if (timingNames.length > 32) {
      const oldest = timingNames.shift();
      if (oldest !== undefined) performance.clearMeasures(oldest);
    }
  }
}
