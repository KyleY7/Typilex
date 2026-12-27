// Vector geometry shared with the leaf in App.tsx. This build asset is not a runtime dependency.
import { createCanvas, Path2D } from '@napi-rs/canvas';
import { mkdirSync, writeFileSync } from 'node:fs';
const output = new URL('../build/', import.meta.url);
mkdirSync(output, { recursive: true });
function png(size) {
  const surface = createCanvas(size, size);
  const c = surface.getContext('2d');
  c.scale(size / 32, size / 32);
  c.fillStyle = '#1b1b1b';
  c.beginPath();
  c.roundRect(1, 1, 30, 30, 8);
  c.fill();
  c.strokeStyle = '#fff';
  c.lineWidth = size < 32 ? 2.25 : 1.85;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.translate(4, 4);
  c.stroke(new Path2D('M20 4C8 2 3 7 5 15c7 5 16 1 15-11Z M4 21 15 10'));
  return surface.toBuffer('image/png');
}
writeFileSync(new URL('icon.png', output), png(1024));
const sizes = [16, 24, 32, 48, 64, 128, 256];
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
const frames = sizes.map((size, i) => {
  const frame = png(size);
  const pos = 6 + i * 16;
  header[pos] = header[pos + 1] = size % 256;
  header.writeUInt16LE(1, pos + 4);
  header.writeUInt16LE(32, pos + 6);
  header.writeUInt32LE(frame.length, pos + 8);
  header.writeUInt32LE(offset, pos + 12);
  offset += frame.length;
  return frame;
});
writeFileSync(new URL('icon.ico', output), Buffer.concat([header, ...frames]));
