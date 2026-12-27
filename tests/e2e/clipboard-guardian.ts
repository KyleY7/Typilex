import { _electron as electron } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

interface GuardianApi {
  capture(): Promise<void>;
  seed(): Promise<void>;
  readText(): string;
  readHtml(): Promise<string>;
  write(text: string, html?: string): Promise<void>;
  restore(): Promise<void>;
}

type GuardianGlobal = typeof globalThis & { __m1ClipboardGuardian: GuardianApi };

/** Never serialize the user's clipboard contents out of the guardian process. */
export async function protectClipboard() {
  const root = resolve('../../work/clipboard-guardian');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'run-'));
  const runtime = resolve('node_modules/electron-clipboard-test-runtime');
  const executablePath = join(
    runtime,
    'dist',
    (await readFile(join(runtime, 'path.txt'), 'utf8')).trim(),
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const guardian = await electron.launch({
    executablePath,
    args: [resolve('tests/e2e/clipboard-guardian-main.mjs'), `--user-data-dir=${directory}`],
    env,
  });
  try {
    // Every MIME payload is materialized before the first write. If capture
    // fails, the existing clipboard has not been touched.
    await guardian.evaluate(async () =>
      (globalThis as GuardianGlobal).__m1ClipboardGuardian.capture(),
    );
  } catch (error) {
    await guardian.close();
    throw error;
  }
  return {
    write: (text: string, html?: string) =>
      guardian.evaluate(
        async (_, { text, html }) =>
          (globalThis as GuardianGlobal).__m1ClipboardGuardian.write(text, html),
        { text, html },
      ),
    seed: () =>
      guardian.evaluate(async () => (globalThis as GuardianGlobal).__m1ClipboardGuardian.seed()),
    readHtml: () =>
      guardian.evaluate(() => (globalThis as GuardianGlobal).__m1ClipboardGuardian.readHtml()),
    readText: () =>
      guardian.evaluate(() => (globalThis as GuardianGlobal).__m1ClipboardGuardian.readText()),
    async restore() {
      // Close only after successful restoration. On failure the process still
      // holds the saved data, instead of destroying its only materialized copy.
      await guardian.evaluate(async () =>
        (globalThis as GuardianGlobal).__m1ClipboardGuardian.restore(),
      );
      await guardian.close();
      const within = relative(root, directory);
      if (!within || within.startsWith('..') || isAbsolute(within))
        throw new Error(`Refusing to remove a path outside the clipboard test root: ${directory}`);
      await rm(directory, { recursive: true, force: true });
    },
  };
}
