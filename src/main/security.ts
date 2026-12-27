import { tr } from '../shared/i18n';
import path from 'node:path';
import { DocumentError, type LineEnding, type SaveRequest } from '../shared/contracts';

export function externalUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 16_384) {
    throw new DocumentError('INVALID_URL', tr('链接格式无效。'));
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new DocumentError('INVALID_URL', tr('链接格式无效。'));
  }
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
    throw new DocumentError('UNSAFE_SCHEME', tr('只允许通过系统打开网页或邮件链接。'));
  }
  if (parsed.username || parsed.password) {
    throw new DocumentError('INVALID_URL', tr('外部链接不能包含登录凭据。'));
  }
  return parsed.href;
}

export function safeResourcePath(root: string, relative: string): string {
  const resolved = path.resolve(root, relative);
  const remainder = path.relative(root, resolved);
  if (remainder === '..' || remainder.startsWith(`..${path.sep}`) || path.isAbsolute(remainder)) {
    throw new DocumentError('RESOURCE_OUTSIDE_ROOT', tr('资源超出应用目录。'));
  }
  return resolved;
}

function isEnding(value: unknown): value is LineEnding {
  return value === 'LF' || value === 'CRLF' || value === 'CR';
}

export function validateDroppedPaths(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > 256 ||
    value.some(
      (file) =>
        typeof file !== 'string' ||
        file.length > 32768 ||
        file.includes('\0') ||
        !path.isAbsolute(file),
    )
  )
    throw new DocumentError('INVALID_DROP', tr('请一次拖入 1 到 256 个本地文件或文件夹。'));
  return [...new Set<string>(value)];
}

export function requiredString(value: unknown, name: string, max = 4096): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw new DocumentError('INVALID_ARGUMENT', tr('{0}无效。', name));
  }
  return value;
}

export function validateSaveRequest(value: unknown): SaveRequest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new DocumentError('INVALID_ARGUMENT', tr('保存请求无效。'));
  }
  const request = value as Record<string, unknown>;
  const allowed = new Set([
    'id',
    'revision',
    'ownershipEpoch',
    'text',
    'newlines',
    'defaultLineEnding',
    'encoding',
    'bom',
    'saveAs',
    'copyOnly',
    'automatic',
  ]);
  if (Object.keys(request).some((key) => !allowed.has(key))) {
    throw new DocumentError('INVALID_ARGUMENT', tr('保存请求含未知字段。'));
  }
  requiredString(request.id, tr('文档标识'), 128);
  requiredString(request.encoding, tr('编码'), 80);
  if (
    (request.ownershipEpoch !== undefined &&
      (!Number.isSafeInteger(request.ownershipEpoch) || (request.ownershipEpoch as number) < 0)) ||
    !Number.isSafeInteger(request.revision) ||
    (request.revision as number) < 0 ||
    typeof request.text !== 'string' ||
    request.text.length > 128 * 1024 * 1024 ||
    typeof request.bom !== 'boolean' ||
    typeof request.saveAs !== 'boolean' ||
    (request.copyOnly !== undefined && typeof request.copyOnly !== 'boolean') ||
    (request.copyOnly === true && (request.saveAs || request.automatic === true)) ||
    (request.automatic !== undefined && typeof request.automatic !== 'boolean') ||
    (request.automatic === true && request.saveAs) ||
    !isEnding(request.defaultLineEnding) ||
    !Array.isArray(request.newlines) ||
    request.newlines.length > request.text.length
  ) {
    throw new DocumentError('INVALID_ARGUMENT', tr('保存内容或元数据无效。'));
  }
  let previous = -1;
  for (const candidate of request.newlines as unknown[]) {
    if (candidate === null || typeof candidate !== 'object') {
      throw new DocumentError('INVALID_ARGUMENT', tr('换行映射无效。'));
    }
    const item = candidate as Record<string, unknown>;
    if (
      !Number.isSafeInteger(item.offset) ||
      (item.offset as number) <= previous ||
      (item.offset as number) >= request.text.length ||
      request.text[item.offset as number] !== '\n' ||
      !isEnding(item.ending)
    ) {
      throw new DocumentError('INVALID_ARGUMENT', tr('换行映射位置无效。'));
    }
    previous = item.offset as number;
  }
  return request as unknown as SaveRequest;
}

export function isTrustedFrameUrl(actual: string, expected: string): boolean {
  try {
    const left = new URL(actual);
    const right = new URL(expected);
    return (
      left.protocol === right.protocol &&
      left.hostname === right.hostname &&
      left.port === right.port &&
      left.pathname === right.pathname &&
      left.search === right.search &&
      !left.username &&
      !left.password
    );
  } catch {
    return false;
  }
}
