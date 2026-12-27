import {
  defaultPage,
  labels,
  validPage,
  validArgs,
  type ExportFormat,
  type ExportSettings,
} from '../../shared/export-contracts';
export function readSettings(format?: ExportFormat): ExportSettings {
  try {
    const saved = JSON.parse(
      localStorage.getItem('typilex.export.' + (format ?? 'last')) ?? 'null',
    );
    if (
      saved &&
      Object.hasOwn(labels, saved.format) &&
      (!format || format === saved.format) &&
      validPage(saved.page) &&
      validArgs(saved.args)
    )
      return { format: saved.format, page: saved.page, args: saved.args };
  } catch {
    /* Continue with defaults. */
  }
  return { format: format ?? 'pdf', page: { ...defaultPage }, args: '' };
}
export function remember(settings: ExportSettings, last = false) {
  try {
    localStorage.setItem(
      'typilex.export.' + (last ? 'last' : settings.format),
      JSON.stringify(settings),
    );
    return true;
  } catch {
    return false;
  }
}
