import { app, clipboard, ClipboardItem } from 'electron';

// Test-only, windowless process. Keep the user's materialized clipboard payloads
// here while a different Electron runtime exercises its real native copy path.
let saved;
globalThis.__m1ClipboardGuardian = {
  async capture() {
    await app.whenReady();
    if (saved) throw new Error('Clipboard was already captured');
    const snapshots = await Promise.all(
      (await clipboard.read())
        .filter((item) => item.types.length > 0)
        .map(async (item) => {
          const entries = await Promise.all(
            item.types.map(async (type) => [type, await item.getType(type)]),
          );
          return new ClipboardItem(Object.fromEntries(entries));
        }),
    );
    saved = snapshots;
  },
  async seed() {
    if (!saved) throw new Error('The clipboard must be captured before a test write');
    await clipboard.write([
      new ClipboardItem({ 'text/plain': 'MyEditor controlled test clipboard' }),
    ]);
  },
  async readHtml() {
    const item = (await clipboard.read()).find((entry) => entry.types.includes('text/html'));
    if (!item) return '';
    const payload = await item.getType('text/html');
    return typeof payload === 'string' ? payload : payload.text();
  },
  readText() {
    return clipboard.readText();
  },
  async write(text, html) {
    if (!saved) throw new Error('The clipboard must be captured before a test write');
    await clipboard.write([
      new ClipboardItem({ 'text/plain': text, ...(html ? { 'text/html': html } : {}) }),
    ]);
  },
  async restore() {
    if (!saved) return;
    if (saved.length) await clipboard.write(saved);
    else clipboard.clear();
    saved = undefined;
  },
};
