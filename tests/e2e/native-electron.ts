import { chromium, expect, type Browser } from '@playwright/test';
import { spawn, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import {
  afterVisibleFrame,
  initializeDialogs,
  removeRunDirectory,
  temporaryRoot,
  type EditorApplication,
  type RunningEditor,
} from './electron-helpers';

interface InspectorResult {
  result?: { value?: unknown };
  exceptionDetails?: unknown;
}

/** Spawn the product unchanged, then attach; no Playwright Electron preload. */
export async function launchNativeEditor(
  options: { profile?: string; paths?: string[] } = {},
): Promise<RunningEditor & { crashTree(): Promise<number> }> {
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'native-'));
  const profile = options.profile ?? join(directory, 'profile');
  const executablePath = process.env.MYEDITOR_EXECUTABLE
    ? resolve(process.env.MYEDITOR_EXECUTABLE)
    : null;
  const require = createRequire(resolve('package.json'));
  const executable = executablePath ?? (require('electron') as string);
  const args = [
    ...(executablePath ? [] : [resolve('out/main/index.js')]),
    `--user-data-dir=${profile}`,
    '--inspect=0',
    '--remote-debugging-port=0',
    ...(options.paths ?? []),
  ];
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production' };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const launchStarted = performance.now();
  const child = spawn(executable, args, {
    env,
    // The GUI product must show its first native window for this benchmark.
    windowsHide: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  let browser: Browser | undefined;
  let socket: WebSocket | undefined;
  let closed = false;
  const inspectorConnections: Array<{ attempt: number; error?: string }> = [];
  const endpoints = new Promise<{ node: string; chrome: string }>((done, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Native debugger endpoints timed out: ${logs}`)),
      30_000,
    );
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Native process exited ${code}: ${logs}`));
    });
    const read = (data: Buffer) => {
      logs = (logs + data.toString()).slice(-524_288);
      const node = /Debugger listening on (ws:\/\/[^\s]+)/.exec(logs)?.[1];
      const chrome = /DevTools listening on (ws:\/\/[^\s]+)/.exec(logs)?.[1];
      if (node && chrome) {
        clearTimeout(timer);
        done({ node, chrome });
      }
    };
    child.stderr.on('data', read);
    child.stdout.on('data', read);
  });
  const forceCleanup = async () => {
    socket?.close();
    if (child.exitCode === null) child.kill();
    await browser?.close().catch(() => undefined);
    await removeRunDirectory(directory);
  };
  try {
    const endpoint = await endpoints;
    const inspectorAddress = new URL(endpoint.node);
    if (
      inspectorAddress.protocol !== 'ws:' ||
      !['127.0.0.1', '[::1]', 'localhost'].includes(inspectorAddress.hostname) ||
      inspectorAddress.username ||
      inspectorAddress.password
    )
      throw new Error('The child inspector must be an uncredentialed loopback WebSocket');
    for (let attempt = 1; attempt <= 3; attempt++) {
      // Node's browser-compatible global WebSocket rejects valid inspector ports
      // such as 6666 under the Fetch bad-port policy. This is a Node-only client.
      socket = new WebSocket(endpoint.node, { perMessageDeflate: false });
      const candidate = socket;
      try {
        await new Promise<void>((done, reject) => {
          const timer = setTimeout(
            () => reject(new Error('Native inspector connection timed out')),
            3000,
          );
          candidate.addEventListener(
            'open',
            () => {
              clearTimeout(timer);
              done();
            },
            { once: true },
          );
          candidate.addEventListener(
            'error',
            (event) => {
              clearTimeout(timer);
              reject(
                new Error(
                  `Native inspector connection failed: ${event.message || event.error?.message || event.type}`,
                ),
              );
            },
            { once: true },
          );
        });
        inspectorConnections.push({ attempt });
        break;
      } catch (error) {
        candidate.close();
        inspectorConnections.push({
          attempt,
          error: error instanceof Error ? error.message : String(error),
        });
        if (attempt === 3 || child.exitCode !== null || child.signalCode !== null)
          throw new Error(
            `Native inspector unavailable for the existing child: ${JSON.stringify(inspectorConnections)}\n${logs}`,
            { cause: error },
          );
        // Reattach to this confirmed-live process; never relaunch the application.
        await new Promise((done) => setTimeout(done, 150));
      }
    }
    const inspector = socket!;
    let sequence = 0;
    const pending = new Map<
      number,
      {
        resolve(value: InspectorResult): void;
        reject(error: Error): void;
        timer: ReturnType<typeof setTimeout>;
      }
    >();
    inspector.addEventListener('message', (message) => {
      const response = JSON.parse(String(message.data)) as {
        id?: number;
        result?: InspectorResult;
        error?: unknown;
      };
      if (!response.id) return;
      const waiter = pending.get(response.id);
      if (!waiter) return;
      pending.delete(response.id);
      clearTimeout(waiter.timer);
      if (response.error) waiter.reject(new Error(JSON.stringify(response.error)));
      else waiter.resolve(response.result ?? {});
    });
    inspector.addEventListener('close', () => {
      for (const waiter of pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error('Native inspector disconnected'));
      }
      pending.clear();
    });
    const evaluate = async <R, Arg>(
      fn: string | ((electron: typeof import('electron'), arg: Arg) => R | Promise<R>),
      arg?: Arg,
    ): Promise<R> => {
      const expression =
        typeof fn === 'string'
          ? fn
          : `(${fn.toString()})(process.mainModule.require('electron'),${arg === undefined ? 'undefined' : JSON.stringify(arg)})`;
      const id = ++sequence;
      const result = await new Promise<InspectorResult>((done, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Native main evaluation timed out'));
        }, 30_000);
        pending.set(id, { resolve: done, reject, timer });
        inspector.send(
          JSON.stringify({
            id,
            method: 'Runtime.evaluate',
            params: { expression, returnByValue: true, awaitPromise: true },
          }),
        );
      });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result?.value as R;
    };
    const attached = await chromium.connectOverCDP(endpoint.chrome);
    browser = attached;
    const context = attached.contexts()[0];
    if (!context) throw new Error('Native browser context missing');
    const page = context.pages()[0] ?? (await context.waitForEvent('page', { timeout: 30_000 }));
    await expect(page).toHaveURL(/^myeditor:\/\/app\/w\//);
    await expect(page.locator('.cm-content')).toBeVisible();
    await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'true');
    await afterVisibleFrame(page);
    await expect
      .poll(() => evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible()))
      .toBe(true);
    await page.bringToFront();
    // Bringing a CDP target to front alone doesn't ensure OS menu routing on Windows.
    if (process.platform === 'win32') {
      await evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows().find(
          (w) => w.isVisible() && w.webContents.getURL().startsWith('myeditor://app/w/'),
        );
        if (win && !win.isFocused()) win.focus();
      });
    }
    const readyObserved = performance.now();
    const app: EditorApplication = {
      evaluate,
      context: () => context,
      async close() {
        if (closed) return;
        if (child.exitCode !== null || child.signalCode !== null) {
          closed = true;
          inspector.close();
          await attached.close().catch(() => undefined);
          return;
        }
        closed = true;
        // Discard only this launcher's isolated fixture process at teardown.
        await evaluate(({ app }) => {
          setTimeout(() => app.exit(0), 50);
        }).catch(() => undefined);
        inspector.close();
        await new Promise<void>((done) => {
          if (child.exitCode !== null) return done();
          const timer = setTimeout(() => {
            child.kill();
            done();
          }, 5_000);
          child.once('exit', () => {
            clearTimeout(timer);
            done();
          });
        });
        await attached.close().catch(() => undefined);
      },
    };
    const packaged = await app.evaluate(({ app }) => app.isPackaged);
    expect(packaged).toBe(Boolean(executablePath));
    await initializeDialogs(app);
    let childCommands: unknown = null;
    if (process.platform === 'win32') {
      const { stdout } = await promisify(execFile)('powershell.exe', [
        '-NoProfile',
        '-Command',
        `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -eq ${child.pid} -or $_.ParentProcessId -eq ${child.pid} } | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Depth 3`,
      ]);
      childCommands = JSON.parse(stdout) as unknown;
    }
    return {
      app,
      page,
      directory,
      launchStarted,
      readyObserved,
      executablePath,
      packaged,
      launchMetadata: {
        method: 'native-spawn-cdp',
        inspectorTransport: 'node-ws',
        executable,
        args,
        childCommands,
        inspectorConnections,
      },
      async crashTree() {
        const pid = child.pid;
        if (
          process.platform !== 'win32' ||
          closed ||
          !pid ||
          child.exitCode !== null ||
          child.signalCode !== null ||
          !resolve(profile).startsWith(temporaryRoot + '\\') ||
          !args.includes('--user-data-dir=' + profile) ||
          !(await evaluate(
            ({ app }, expected) =>
              process.pid === expected.pid && app.getPath('userData') === expected.profile,
            { pid, profile },
          ))
        )
          throw new Error('Expected a live isolated Windows test process');
        const exited = new Promise<void>((done) => child.once('exit', () => done()));
        await promisify(execFile)('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
        });
        await exited;
        closed = true;
        inspector.close();
        await attached.close().catch(() => undefined);
        return pid;
      },
      async close() {
        await app.close();
        await removeRunDirectory(directory);
      },
    };
  } catch (error) {
    await forceCleanup();
    throw error;
  }
}
