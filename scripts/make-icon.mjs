// Vector geometry shared with the leaf in App.tsx. This build asset is not a runtime dependency.
import { createCanvas, Path2D } from '@napi-rs/canvas';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
const output = new URL('../build/', import.meta.url);
mkdirSync(output, { recursive: true });
const mark = JSON.parse(readFileSync(new URL('../src/shared/holly.json', import.meta.url), 'utf8'));
function png(size) {
  const surface = createCanvas(size, size);
  const c = surface.getContext('2d');
  const sizeFactor = size / 100;
  c.scale(sizeFactor, sizeFactor);
  c.fillStyle = '#141413';
  c.fill(new Path2D(mark.tile));
  c.translate(12, 11);
  c.scale(76 / 850, 76 / 850);
  c.translate(-210, -205);
  c.fillStyle = '#FBF9F4';
  c.fill(new Path2D(mark.leaf));
  const small = size < 64;
  c.fill(new Path2D(small ? mark.smallNib : mark.nib));
  c.fillStyle = c.strokeStyle = '#141413';
  for (const x of [592, 768]) {
    c.beginPath();
    c.ellipse(
      x,
      554,
      size === 16 ? 52 : small ? 33 : 21,
      size === 16 ? 56 : small ? 39 : 28,
      0,
      0,
      Math.PI * 2,
    );
    c.fill();
  }
  if (size > 16) {
    c.lineCap = 'round';
    c.lineWidth = small ? 30 : 18;
    c.stroke(new Path2D('M650 580 C665 602 695 602 710 580'));
  }
  if (!small) {
    c.beginPath();
    c.arc(480, 873, 31, 0, Math.PI * 2);
    c.fill();
    c.fill(new Path2D('M360 1063 L470 867 L490 879 Z'));
  }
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
