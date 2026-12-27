import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const source = 'https://www.unicode.org/Public/17.0.0/ucd/CaseFolding.txt';
const license = 'https://www.unicode.org/license.txt';
const response = await fetch(source);
if (!response.ok) throw new Error(`Unicode data: ${response.status}`);
const raw = await response.text();
if (!raw.startsWith('# CaseFolding-17.0.0.txt')) throw new Error('Unexpected Unicode version');
const mappings = {};
for (const line of raw.split('\n')) {
  const match = /^([0-9A-F]+); ([CF]); ([0-9A-F ]+);/.exec(line);
  if (match)
    mappings[parseInt(match[1], 16)] = String.fromCodePoint(
      ...match[3]
        .trim()
        .split(' ')
        .map((code) => parseInt(code, 16)),
    );
}
if (Object.keys(mappings).length < 1500) throw new Error('Incomplete case folding data');
const noticeResponse = await fetch(license);
if (!noticeResponse.ok) throw new Error(`Unicode license: ${noticeResponse.status}`);
const notice = await noticeResponse.text();
if (!notice.includes('UNICODE LICENSE V3')) throw new Error('Unexpected Unicode license');
await mkdir(new URL('../licenses/', import.meta.url), { recursive: true });
await writeFile(new URL('../licenses/Unicode-3.0.txt', import.meta.url), notice);
await writeFile(
  new URL('../src/shared/markdown/unicode-case-folding.json', import.meta.url),
  JSON.stringify(mappings, null, 2) + '\n',
);
await writeFile(
  new URL('../licenses/unicode-case-folding-source.json', import.meta.url),
  JSON.stringify(
    {
      version: '17.0.0',
      source,
      sha256: createHash('sha256').update(raw).digest('hex'),
      mappings: Object.keys(mappings).length,
      license,
    },
    null,
    2,
  ) + '\n',
);
console.log(`Generated ${Object.keys(mappings).length} Unicode 17.0.0 default full fold mappings`);
