import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
// Test infrastructure only. Never bundled into the application.
import { parseTraceJson } from './trace-analysis';

export const traceProcessorSha256 =
  '100334b6091596fbc97f872556849a5747bf47a7f7190c485ba8cea8d2409c7b';

export async function readNativeTrace(
  rawPath: string,
  exportedPath: string,
  processorPath = process.env.PERFETTO_TRACE_PROCESSOR,
) {
  const raw = await readFile(rawPath);
  if (!raw.length) throw new Error('Empty native trace');
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const rawSha256 = sha256(raw);
  if (raw.subarray(0, 256).toString('utf8').trimStart().startsWith('{')) {
    const trace = parseTraceJson(raw.toString('utf8'));
    if (!trace.traceEvents.length) throw new Error('Native trace has no events');
    return { ...trace, conversion: { format: 'json', rawPath, rawSha256 } };
  }
  if (!processorPath) throw new Error('Perfetto trace requires PERFETTO_TRACE_PROCESSOR');
  if (sha256(await readFile(processorPath)) !== traceProcessorSha256)
    throw new Error('Unreviewed Perfetto trace processor');
  const rawAbsolute = resolve(rawPath),
    exportedAbsolute = resolve(exportedPath);
  if (dirname(rawAbsolute) !== dirname(exportedAbsolute) || rawAbsolute === exportedAbsolute)
    throw new Error('Export must use a separate file beside its retained raw trace');
  try {
    await stat(exportedAbsolute);
    throw new Error('Preserve an existing trace export');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  // export_json takes a SQL string. Paths remain arguments, never shell text.
  const sqlPath = exportedAbsolute.replaceAll('\\', '/').replaceAll("'", "''");
  const { stdout, stderr } = await promisify(execFile)(
    processorPath,
    ['query', rawAbsolute, `SELECT export_json('${sqlPath}');`],
    { timeout: 120_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
  );
  const json = await readFile(exportedAbsolute),
    trace = parseTraceJson(json.toString('utf8'));
  if (!trace.traceEvents.length) throw new Error('Perfetto export has no trace events');
  return {
    ...trace,
    conversion: {
      format: 'perfetto',
      rawPath: rawAbsolute,
      rawSha256,
      exportedPath: exportedAbsolute,
      exportedSha256: sha256(json),
      processorPath: resolve(processorPath),
      processorSha256: traceProcessorSha256,
      processorOfficialUrl:
        'https://commondatastorage.googleapis.com/perfetto-luci-artifacts/v57.2/windows-amd64/trace_processor_shell.exe',
      stdout,
      stderr,
    },
  };
}
