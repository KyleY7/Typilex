import { tr } from '../shared/i18n';
import { BrowserWindow, nativeImage, session } from 'electron';
import { randomUUID } from 'node:crypto';
import { DocumentError } from '../shared/contracts';
import type { PageSettings } from '../shared/export-contracts';

async function wholePage(window: BrowserWindow, width: number) {
  const contents = window.webContents;
  const client = contents.debugger;
  client.attach('1.3');
  try {
    await client.sendCommand('Emulation.setDeviceMetricsOverride', {
      width,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await contents.insertCSS('html,body{overflow:hidden}body{display:flow-root}');
    const height: number = await contents.executeJavaScript(
      'Math.ceil(document.body.getBoundingClientRect().bottom)',
    );
    if (!Number.isSafeInteger(height) || height <= 0 || height > 30000 || width * height > 24000000)
      throw new DocumentError(
        'PNG_LIMIT',
        tr('长图超过 30000 行像素或 2400 万像素，请减小宽度、拆分文档或改用分页 PDF。'),
      );
    const bytes = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y += 2048) {
      const rows = Math.min(2048, height - y);
      const { data } = await client.sendCommand('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        fromSurface: true,
        clip: { x: 0, y, width, height: rows, scale: 1 },
      });
      const tile = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
      const size = tile.getSize();
      if (size.width !== width || size.height !== rows)
        throw new DocumentError('PNG_SIZE', tr('截图尺寸不符，已停止导出。'));
      tile.toBitmap().copy(bytes, y * width * 4);
    }
    return nativeImage.createFromBitmap(bytes, { width, height }).toPNG();
  } finally {
    if (client.isAttached()) client.detach();
  }
}

export async function renderPage(
  parent: BrowserWindow,
  html: string,
  format: 'pdf' | 'png' | 'print',
  options: PageSettings,
) {
  const partition = session.fromPartition('export-' + randomUUID(), { cache: false });
  const url = 'https://typilex.invalid/document';
  partition.setPermissionRequestHandler((_wc, _permission, reply) => reply(false));
  partition.setPermissionCheckHandler(() => false);
  partition.webRequest.onBeforeRequest((details, reply) =>
    reply({ cancel: details.url !== url && !details.url.startsWith('data:') }),
  );
  partition.protocol.handle(
    'https',
    () =>
      new Response(html, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        },
      }),
  );
  const window = new BrowserWindow({
    show: false,
    parent,
    width: options.width,
    height: 800,
    webPreferences: {
      session: partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (e) => e.preventDefault());
  const dispose = () => {
    if (!window.isDestroyed()) window.destroy();
  };
  parent.once('closed', dispose);
  const timeout = setTimeout(dispose, 60000);
  try {
    await window.loadURL(url);
    await contents.executeJavaScript(
      'Promise.all([document.fonts.ready,...Array.from(document.images,i=>i.decode())]).then(()=>true)',
    );
    if (format === 'png') return await wholePage(window, options.width);
    if (!options.background)
      await contents.insertCSS(
        '@media print{body,body *{background:transparent!important;color:black!important;print-color-adjust:economy!important}}',
      );
    const settings = {
      pageSize: options.paper,
      printBackground: options.background,
      landscape: options.landscape,
    };
    const margin = options.margin / 25.4;
    const sides = (n: number) => ({ left: n, right: n, top: n, bottom: n });
    if (format === 'pdf') return await contents.printToPDF({ ...settings, margins: sides(margin) });
    clearTimeout(timeout);
    return await new Promise<null>((resolve, reject) => {
      contents.once('destroyed', () =>
        reject(new DocumentError('PRINT_FAILED', tr('打印窗口已关闭。'))),
      );
      contents.print(
        {
          ...settings,
          silent: false,
          margins: { marginType: 'custom', ...sides(Math.round(margin * 96)) },
        },
        (ok, reason) => {
          if (ok) resolve(null);
          else reject(new DocumentError('PRINT_FAILED', tr('未打印。') + reason));
        },
      );
    });
  } finally {
    clearTimeout(timeout);
    parent.removeListener('closed', dispose);
    dispose();
    partition.protocol.unhandle('https');
  }
}
