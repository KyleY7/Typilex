import { tr } from '../shared/i18n';
import {
  app,
  Menu,
  type BrowserWindow,
  type Session,
  type MenuItemConstructorOptions,
} from 'electron';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  existsSync,
  copyFileSync,
  constants,
} from 'node:fs';
import { join } from 'node:path';
import { DocumentError } from '../shared/contracts';

const filename = 'en-US-10-2.bdic';
const digest = 'b0d80e6b6c5491879365e176ecbd98074602a663429bcfcfb0a5a8375c051f13';
export function seedDictionary() {
  if (process.platform === 'darwin') return true;

  try {
    const dir = join(app.getPath('userData'), 'Dictionaries');
    mkdirSync(dir, { recursive: true });
    if (lstatSync(dir).isSymbolicLink()) return false;
    const target = join(dir, filename);
    const data = readFileSync(
      join(app.isPackaged ? app.getAppPath() : join(__dirname, '../..'), 'dictionaries', filename),
    );
    if (createHash('sha256').update(data).digest('hex') !== digest) return false;
    try {
      writeFileSync(target, data, { flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const stat = lstatSync(target);
    if (!stat.isFile()) return false;
    if (stat.size !== data.length || !readFileSync(target).equals(data)) {
      const fingerprint =
        stat.size <= 4 * 1024 * 1024
          ? createHash('sha256').update(readFileSync(target)).digest('hex')
          : null;
      const backup = target + '.preserved-' + (fingerprint ?? Date.now());
      if (!fingerprint || !existsSync(backup))
        copyFileSync(target, backup, constants.COPYFILE_EXCL);
      else if (
        !lstatSync(backup).isFile() ||
        lstatSync(backup).size !== stat.size ||
        createHash('sha256').update(readFileSync(backup)).digest('hex') !== fingerprint
      )
        return false;
      const restore = () => {
        try {
          if (!existsSync(target) && !lstatSync(dir).isSymbolicLink() && lstatSync(backup).isFile())
            copyFileSync(backup, target, constants.COPYFILE_EXCL);
        } catch {
          /* The original remains available in the backup. */
        }
      };
      app.once('before-quit', restore);
      app.once('browser-window-created', () => setTimeout(restore, 100));
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
export function prepareSpelling(s: Session, ready: boolean) {
  if (process.platform === 'darwin') return true;
  s.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:0/');
  s.setSpellCheckerEnabled(false);
  try {
    if (!ready || !s.availableSpellCheckerLanguages.includes('en-US')) return false;
    s.setSpellCheckerLanguages(['en-US']);
    s.setSpellCheckerEnabled(true);
    return true;
  } catch {
    return false;
  }
}
export function spellingMenu(window: BrowserWindow, request: unknown) {
  const { word, suggestions, editable } = (request ?? {}) as Record<string, unknown>;
  if (
    typeof word !== 'string' ||
    !/^[\p{L}’'-]{2,64}$/u.test(word) ||
    !Array.isArray(suggestions) ||
    suggestions.length > 6 ||
    !suggestions.every((s) => typeof s === 'string' && /^[\p{L}’' -]{1,80}$/u.test(s)) ||
    typeof editable !== 'boolean'
  )
    throw new DocumentError('INVALID_WORD', tr('拼写请求无效。'));
  return new Promise<{ replacement?: string; added?: boolean } | null>((resolve) => {
    const items: MenuItemConstructorOptions[] = suggestions.map((text: string) => ({
      label: text,
      enabled: editable,
      click: () => resolve({ replacement: text }),
    }));
    if (items.length) items.push({ type: 'separator' });
    items.push({
      label: tr('添加到字典'),
      click: () => {
        if (window.isDestroyed()) return resolve(null);
        resolve({ added: window.webContents.session.addWordToSpellCheckerDictionary(word) });
      },
    });
    Menu.buildFromTemplate(items).popup({
      window,
      callback: () => setImmediate(() => resolve(null)),
    });
  });
}
