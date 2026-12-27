import { tr } from '../../shared/i18n';
import iconv from 'iconv-lite';
import jschardet from 'jschardet';
import { DocumentError } from '../../shared/contracts';

export interface DecodedFile {
  text: string;
  encoding: string;
  bom: boolean;
  warnings: string[];
}

const byteOrderMarks = [
  { bytes: Buffer.from([0xef, 0xbb, 0xbf]), encoding: 'UTF-8' },
  { bytes: Buffer.from([0xff, 0xfe]), encoding: 'UTF-16LE' },
  { bytes: Buffer.from([0xfe, 0xff]), encoding: 'UTF-16BE' },
] as const;

export function canonicalEncoding(encoding: string): string {
  const compact = encoding.toLowerCase().replace(/[\s_-]/g, '');
  const aliases: Readonly<Record<string, string>> = {
    utf8: 'UTF-8',
    ascii: 'ASCII',
    utf16le: 'UTF-16LE',
    ucs2: 'UTF-16LE',
    ucs2le: 'UTF-16LE',
    utf16be: 'UTF-16BE',
    ucs2be: 'UTF-16BE',
    gb2312: 'GB18030',
    gb18030: 'GB18030',
    gbk: 'GBK',
    cp936: 'GBK',
    windows1252: 'windows-1252',
    cp1252: 'windows-1252',
    iso88591: 'ISO-8859-1',
    latin1: 'ISO-8859-1',
  };
  const result = aliases[compact] ?? encoding;
  if (!iconv.encodingExists(result)) {
    throw new DocumentError('ENCODING_UNSUPPORTED', tr('不支持编码 {0}。', encoding));
  }
  if (compact === 'utf16' || compact === 'utf32' || compact.startsWith('utf32')) {
    throw new DocumentError(
      'ENCODING_UNSUPPORTED',
      tr('请选择明确的 UTF-8、UTF-16LE 或 UTF-16BE 编码。'),
    );
  }
  return result;
}

function isValidUtf8(bytes: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function decodeLosslessly(bytes: Buffer, encoding: string): string {
  if (encoding === 'UTF-8' && !isValidUtf8(bytes)) {
    throw new DocumentError(
      'ENCODING_INVALID',
      tr('文件含有非法 UTF-8 字节，请选择文件的实际编码。'),
    );
  }
  const text = iconv.decode(bytes, encoding, { stripBOM: false });
  const encoded = iconv.encode(text, encoding, { addBOM: false });
  if (!encoded.equals(bytes)) {
    throw new DocumentError(
      'ENCODING_INVALID',
      tr('文件不能以 {0} 无损解码，请选择其他编码。', encoding),
    );
  }
  return text;
}

export function decodeFile(bytes: Buffer, requestedEncoding?: string): DecodedFile {
  // UTF-32LE starts with the UTF-16LE mark and must never be silently misidentified.
  if (
    bytes.length >= 4 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0 && bytes[3] === 0) ||
      (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0xfe && bytes[3] === 0xff))
  ) {
    throw new DocumentError('ENCODING_UNSUPPORTED', tr('此阶段不支持 UTF-32，请先转换为 UTF-8。'));
  }
  const mark = byteOrderMarks.find((candidate) =>
    bytes.subarray(0, candidate.bytes.length).equals(candidate.bytes),
  );
  let encoding = requestedEncoding ? canonicalEncoding(requestedEncoding) : mark?.encoding;
  if (mark && encoding !== mark.encoding) {
    throw new DocumentError(
      'ENCODING_BOM_MISMATCH',
      tr('文件的 BOM 表明编码为 {0}。', mark.encoding),
    );
  }
  const payload = mark ? bytes.subarray(mark.bytes.length) : bytes;
  const warnings: string[] = [];
  if (!encoding) {
    if (isValidUtf8(payload)) {
      encoding = 'UTF-8';
    } else {
      const detected = jschardet.detect(payload);
      if (!detected.encoding || detected.confidence < 0.85) {
        throw new DocumentError(
          'ENCODING_UNCERTAIN',
          tr('无法可靠识别文件编码，请使用“指定编码打开”。'),
        );
      }
      encoding = canonicalEncoding(detected.encoding);
      warnings.push(
        tr('编码 {0} 来自自动检测，请核对文本；必要时使用指定编码重新打开。', encoding),
      );
    }
  }
  const text = decodeLosslessly(payload, encoding);
  return { text, encoding, bom: Boolean(mark), warnings };
}

/** Refuse substitutions, including unpaired surrogates and unsupported legacy characters. */
export function encodeFile(text: string, encodingName: string, bom: boolean): Buffer {
  const encoding = canonicalEncoding(encodingName);
  const bytes = iconv.encode(text, encoding, { addBOM: false });
  if (iconv.decode(bytes, encoding, { stripBOM: false }) !== text) {
    throw new DocumentError(
      'ENCODING_UNREPRESENTABLE',
      tr('部分字符无法以 {0} 保存，请改用 UTF-8。', encoding),
    );
  }
  if (!bom) return bytes;
  const mark = byteOrderMarks.find((candidate) => candidate.encoding === encoding);
  if (!mark) {
    throw new DocumentError(
      'ENCODING_BOM_UNSUPPORTED',
      tr('{0} 不支持 BOM，请关闭 BOM 或改用 Unicode 编码。', encoding),
    );
  }
  return Buffer.concat([mark.bytes, bytes]);
}
