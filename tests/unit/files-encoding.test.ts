import { describe, expect, it, vi } from 'vitest';
import iconv from 'iconv-lite';
import jschardet from 'jschardet';
import { decodeFile, encodeFile } from '../../src/main/files/encoding';

describe('file encoding', () => {
  it.each([
    ['UTF-8', false, '汉字 😀\r\nlast'],
    ['UTF-8', true, '汉字 😀\n'],
    ['UTF-16LE', true, '汉字 😀\r\n'],
    ['UTF-16BE', true, '汉字 😀\r'],
    ['UTF-16LE', false, '汉字 😀\n'],
    ['UTF-16BE', false, '汉字 😀\n'],
    ['GB18030', false, '汉字简体中文\r\n'],
    ['GBK', false, '汉字简体中文\n'],
    ['windows-1252', false, 'Café “quoted” €\r\n'],
  ] as const)('losslessly preserves %s BOM=%s', (encoding, bom, text) => {
    const bytes = encodeFile(text, encoding, bom);
    const decoded = decodeFile(bytes, bom || encoding === 'UTF-8' ? undefined : encoding);
    expect(decoded.text).toBe(text);
    expect(decoded.encoding).toBe(encoding);
    expect(decoded.bom).toBe(bom);
    expect(encodeFile(decoded.text, decoded.encoding, decoded.bom)).toEqual(bytes);
  });

  it('treats empty and ASCII files as UTF-8', () => {
    expect(decodeFile(Buffer.alloc(0))).toMatchObject({ text: '', encoding: 'UTF-8', bom: false });
    expect(decodeFile(Buffer.from('hello'))).toMatchObject({ text: 'hello', encoding: 'UTF-8' });
  });

  it('preserves an actual leading U+FEFF after the BOM', () => {
    const bytes = encodeFile('\ufeffcontent', 'UTF-8', true);
    expect(decodeFile(bytes).text).toBe('\ufeffcontent');
  });

  it('rejects truncated UTF-8 and UTF-16 sequences', () => {
    expect(() => decodeFile(Buffer.from([0xc3]), 'UTF-8')).toThrow(/非法 UTF-8/);
    expect(() => decodeFile(Buffer.from([0xff, 0xfe, 0x61]))).toThrow(/无损解码/);
  });

  it('requests an explicit choice when the detector is uncertain', () => {
    const spy = vi.spyOn(jschardet, 'detect').mockReturnValue({
      encoding: 'windows-1252',
      confidence: 0.2,
      language: null,
      mimeType: null,
    });
    try {
      expect(() => decodeFile(Buffer.from([0x80, 0x81, 0x82]))).toThrow(/无法可靠识别/);
    } finally {
      spy.mockRestore();
    }
  });

  it('accepts a reliable legacy candidate with a visible warning', () => {
    const spy = vi
      .spyOn(jschardet, 'detect')
      .mockReturnValue({ encoding: 'GB2312', confidence: 0.99, language: null, mimeType: null });
    try {
      const result = decodeFile(iconv.encode('中文文本', 'gb18030'));
      expect(result).toMatchObject({ text: '中文文本', encoding: 'GB18030', bom: false });
      expect(result.warnings).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('refuses replacement characters and malformed JavaScript surrogate input', () => {
    expect(() => encodeFile('中文 😀', 'GBK', false)).toThrow(/无法以 GBK 保存/);
    expect(() => encodeFile('a\ud800', 'UTF-8', false)).toThrow(/无法以 UTF-8 保存/);
    expect(() => encodeFile('汉字', 'windows-1252', false)).toThrow(/无法以 windows-1252 保存/);
  });

  it('refuses incompatible BOM and ambiguous or unsupported encoding choices', () => {
    expect(() => decodeFile(encodeFile('test', 'UTF-16BE', true), 'UTF-8')).toThrow(/BOM/);
    expect(() => encodeFile('test', 'GBK', true)).toThrow(/不支持 BOM/);
    expect(() => decodeFile(Buffer.from('x'), 'not-a-real-codepage')).toThrow(/不支持编码/);
    expect(() => decodeFile(Buffer.from([0xff, 0xfe, 0, 0, 0x61, 0, 0, 0]))).toThrow(/UTF-32/);
  });
});
