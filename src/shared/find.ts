import { tr } from './i18n';
export interface SearchInput {
  text: string;
  offset: number;
  query: string;
  regex: boolean;
  sensitive: boolean;
  replacement: string;
}
export interface Hit {
  from: number;
  to: number;
  insert: string;
}
export interface SearchResult {
  hits: Hit[];
  truncated: boolean;
  error?: string;
}

const tooLarge = new Error(tr('替换结果过大，请缩小范围。'));
function expand(match: RegExpExecArray, value: string, remaining: number) {
  function part(raw: string, token: string) {
    if (token === '$') return '$';
    if (token === '&') return match[0];
    if (token.startsWith('<'))
      return match.groups?.[token.slice(1, -1)] ?? (match.groups ? '' : raw);
    const index = Number(token);
    if (index < match.length) return match[index] ?? '';
    if (token.length === 2 && Number(token[0]) < match.length)
      return (match[Number(token[0])] ?? '') + token[1];
    return raw;
  }
  return value.replace(/\$(\$|&|[1-9]\d?|<[^>]+>)/gu, (raw: string, token: string) => {
    const result = part(raw, token);
    remaining -= result.length;
    if (remaining < 0) throw tooLarge;
    return result;
  });
}
export function findMatches(input: SearchInput): SearchResult {
  const { text, offset, query, regex, sensitive, replacement } = input;
  const hits: Hit[] = [];
  if (!query) return { hits, truncated: false };
  try {
    const pattern = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(pattern, sensitive ? 'gmu' : 'gimu');
    let units = 0;
    for (let match = re.exec(text); match; match = re.exec(text)) {
      if (hits.length === 100000) return { hits, truncated: true };
      const from = offset + match.index;
      const insert = regex ? expand(match, replacement, 16 * 1024 * 1024 - units) : replacement;
      units += insert.length;
      if (units > 16 * 1024 * 1024)
        return { hits: [], truncated: false, error: tr('替换结果过大，请缩小范围。') };
      hits.push({ from, to: from + match[0].length, insert });
      if (!match[0].length) re.lastIndex += (text.codePointAt(re.lastIndex) ?? 0) > 65535 ? 2 : 1;
    }
    return { hits, truncated: false };
  } catch (e) {
    if (e === tooLarge) return { hits: [], truncated: false, error: tooLarge.message };
    return { hits: [], truncated: false, error: tr('正则表达式无效。') };
  }
}
