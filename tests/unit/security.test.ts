import { describe, expect, it } from 'vitest';
import path from 'node:path';
import {
  externalUrl,
  isTrustedFrameUrl,
  safeResourcePath,
  validateSaveRequest,
  validateDroppedPaths,
} from '../../src/main/security';

describe('IPC and URL boundaries', () => {
  it('requires bounded absolute native drop paths and deduplicates identical entries', () => {
    const file = path.resolve('test 文件.md');
    for (const input of [
      file,
      [],
      [file + '\0'],
      ['../relative.md'],
      [null],
      Array(257).fill(file),
    ])
      expect(() => validateDroppedPaths(input)).toThrow();
    expect(validateDroppedPaths([file, file])).toEqual([file]);
  });
  it.each(['javascript:alert(1)', 'file:///C:/private.md', 'data:text/html,hello', 'cmd:test'])(
    'rejects external scheme %s',
    (value) => expect(() => externalUrl(value)).toThrow(),
  );
  it('accepts only parsed web and mail links without credentials', () => {
    expect(externalUrl('https://example.com/path')).toBe('https://example.com/path');
    expect(externalUrl('mailto:writer@example.com')).toBe('mailto:writer@example.com');
    expect(() => externalUrl('https://user:secret@example.com')).toThrow();
  });
  it('does not authorize paths outside a resource root', () => {
    const root = path.resolve('tests/fixtures');
    expect(safeResourcePath(root, 'demo.md')).toBe(path.join(root, 'demo.md'));
    expect(() => safeResourcePath(root, '../private.txt')).toThrow();
  });
  it('matches an exact trusted page rather than a shared scheme', () => {
    const expected = 'myeditor://app/w/known/index.html';
    expect(isTrustedFrameUrl(`${expected}#section`, expected)).toBe(true);
    expect(isTrustedFrameUrl('myeditor://app/w/other/index.html', expected)).toBe(false);
    expect(isTrustedFrameUrl('myeditor://evil/w/known/index.html', expected)).toBe(false);
    expect(isTrustedFrameUrl('https://app/w/known/index.html', expected)).toBe(false);
  });
  it('rejects injected paths and malformed newline coordinates before disk access', () => {
    const request = {
      id: 'document',
      revision: 1,
      text: 'a\nb',
      newlines: [{ offset: 1, ending: 'CRLF' }],
      defaultLineEnding: 'LF',
      encoding: 'utf8',
      bom: false,
      saveAs: false,
    };
    expect(validateSaveRequest(request).text).toBe('a\nb');
    expect(() => validateSaveRequest({ ...request, copyOnly: 'true' })).toThrow();
    expect(() => validateSaveRequest({ ...request, copyOnly: true, saveAs: true })).toThrow();
    expect(() => validateSaveRequest({ ...request, copyOnly: true, automatic: true })).toThrow();
    expect(() => validateSaveRequest({ ...request, automatic: 'true' })).toThrow();
    expect(() => validateSaveRequest({ ...request, automatic: true, saveAs: true })).toThrow();
    expect(() => validateSaveRequest({ ...request, path: 'C:/private.md' })).toThrow();
    expect(() =>
      validateSaveRequest({ ...request, newlines: [{ offset: 0, ending: 'LF' }] }),
    ).toThrow();
    expect(() => validateSaveRequest({ ...request, revision: -1 })).toThrow();
    expect(() => validateSaveRequest({ ...request, text: 42 })).toThrow();
  });
});
