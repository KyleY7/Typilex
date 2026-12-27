import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';

export async function writeStateFile(
  file: string,
  contents: string | Buffer,
  rename: typeof fs.rename = fs.rename,
): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = path.join(path.dirname(file), `.state-${randomUUID()}.tmp`);
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  let created = false;
  try {
    handle = await fs.open(temporary, 'wx', 0o600);
    created = true;
    await handle.writeFile(contents, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temporary, file);
        break;
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (attempt >= 3 || !['EPERM', 'EBUSY', 'EACCES'].includes(String(code))) throw error;
        await new Promise((done) => setTimeout(done, 20 * 2 ** attempt));
      }
    }
    created = false;
  } finally {
    await handle?.close().catch(() => undefined);
    if (created) await fs.unlink(temporary).catch(() => undefined);
  }
}
