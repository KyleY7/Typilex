export const pandocFormats = {
  docx: 'docx',
  odt: 'odt',
  rtf: 'rtf',
  epub: 'epub',
  latex: 'tex',
  org: 'org',
  textile: 'textile',
  rst: 'rst',
  opml: 'opml',
  mediawiki: 'mediawiki',
  dokuwiki: 'dokuwiki',
} as const;
export type PandocFormat = keyof typeof pandocFormats;
export function isPandoc(format: unknown): format is PandocFormat {
  return typeof format === 'string' && Object.hasOwn(pandocFormats, format);
}
export type ExportFormat = 'html' | 'plainHtml' | 'pdf' | 'png' | 'print' | PandocFormat;
export const labels: Record<ExportFormat, string> = {
  html: 'HTML（当前主题）',
  plainHtml: 'HTML（无主题）',
  pdf: 'PDF',
  png: '整页 PNG',
  print: '系统打印',
  docx: 'Word',
  odt: 'OpenDocument',
  rtf: 'RTF',
  epub: 'EPUB',
  latex: 'LaTeX',
  org: 'Org',
  textile: 'Textile',
  rst: 'reStructuredText',
  opml: 'OPML',
  mediawiki: 'MediaWiki',
  dokuwiki: 'DokuWiki',
};
export interface ExportSettings {
  format: ExportFormat;
  page: PageSettings;
  args: string;
}
export function validArgs(args: unknown): args is string {
  return (
    typeof args === 'string' &&
    args.length <= 512 &&
    (!args.trim() ||
      args
        .trim()
        .split(/\s+/)
        .every((option) =>
          /^--(?:standalone|toc|number-sections|toc-depth=[1-6]|wrap=(?:auto|none|preserve)|columns=[1-9][0-9]{1,2}|no-highlight)$/.test(
            option,
          ),
        ))
  );
}
export interface PageSettings {
  paper: 'A4' | 'Letter' | 'A5';
  width: number;
  margin: number;
  landscape: boolean;
  background: boolean;
}
export const defaultPage: PageSettings = {
  paper: 'A4',
  width: 1024,
  margin: 15,
  landscape: false,
  background: true,
};
export function validPage(value: unknown): value is PageSettings {
  const settings = value as PageSettings;
  return (
    !!settings &&
    ['A4', 'Letter', 'A5'].includes(settings.paper) &&
    Number.isInteger(settings.margin) &&
    settings.margin >= 0 &&
    settings.margin <= 40 &&
    Number.isInteger(settings.width) &&
    settings.width >= 480 &&
    settings.width <= 2000 &&
    typeof settings.background === 'boolean' &&
    typeof settings.landscape === 'boolean'
  );
}
export interface ExportRequest extends ExportSettings {
  id: string;
  revision: number;
  ownershipEpoch: number;
  payload: string;
  overwrite: boolean;
}
export interface ExportResult {
  canceled: boolean;
  name?: string;
}
