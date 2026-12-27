import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface RoundtripFixture {
  name: string;
  bytes: Buffer;
  logicalText: string;
  suffixBytes: Buffer;
}

const mixed = '# 编码与换行\r\n第一段\nsecond\r最后一行';
const logical = mixed.replace(/\r\n|\r/g, '\n');

export const roundtripFixtures: RoundtripFixture[] = [
  {
    name: 'utf8-lf.md',
    bytes: Buffer.from('# UTF-8\n中文与 emoji 📝\n'),
    logicalText: '# UTF-8\n中文与 emoji 📝\n',
    suffixBytes: Buffer.from('END'),
  },
  {
    name: 'utf8-bom-mixed.md',
    bytes: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(mixed)]),
    logicalText: logical,
    suffixBytes: Buffer.from('END'),
  },
  {
    name: 'utf16le-bom-mixed.md',
    bytes: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(mixed, 'utf16le')]),
    logicalText: logical,
    suffixBytes: Buffer.from('END', 'utf16le'),
  },
  {
    name: 'utf16be-bom-mixed.md',
    bytes: Buffer.concat([
      Buffer.from([0xfe, 0xff]),
      Buffer.from(mixed, 'utf16le').swap16(),
    ]),
    logicalText: logical,
    suffixBytes: Buffer.from('END', 'utf16le').swap16(),
  },
  {
    name: 'empty.md',
    bytes: Buffer.alloc(0),
    logicalText: '',
    suffixBytes: Buffer.from('END'),
  },
  {
    name: 'no-terminal-newline.md',
    bytes: Buffer.from('no terminal newline'),
    logicalText: 'no terminal newline',
    suffixBytes: Buffer.from('END'),
  },
];

export interface OpenFixture {
  name: string;
  text: string;
  bytes: number;
}

function exactUtf8Text(seed: string, bytes: number): string {
  const seedBytes = Buffer.byteLength(seed, 'utf8');
  const count = Math.floor(bytes / seedBytes);
  return seed.repeat(count) + ' '.repeat(bytes - count * seedBytes);
}

/** Exactly 1 MiB of UTF-8, without truncating a multi-byte code point. */
export function oneMebibyteFixtures(): OpenFixture[] {
  const bytes = 1024 * 1024;
  return [
    { name: 'ascii-blocks.md', seed: '# Heading\n\nA paragraph of plain Markdown.\n\n' },
    { name: 'chinese-blocks.md', seed: '# 中文标题\n\n这是用于打开性能测量的中文段落。\n\n' },
    { name: 'ascii-long-line.md', seed: 'long-line-without-newline ' },
  ].map(({ name, seed }) => ({ name, text: exactUtf8Text(seed, bytes), bytes }));
}

export async function writeRoundtripFixtures(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  await Promise.all(
    roundtripFixtures.map(({ name, bytes }) => writeFile(join(directory, name), bytes)),
  );
}
