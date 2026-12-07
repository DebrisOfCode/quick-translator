// Generates the translator's PNG icons (no external dependencies).
// Usage: node tools/make-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'icons');
fs.mkdirSync(outDir, { recursive: true });

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Shapes in normalized coordinates (0..1)
function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
function inTriangle(x, y, [ax, ay], [bx, by], [cx, cy]) {
  const d1 = (x - bx) * (ay - by) - (ax - bx) * (y - by);
  const d2 = (x - cx) * (by - cy) - (bx - cx) * (y - cy);
  const d3 = (x - ax) * (cy - ay) - (cx - ax) * (y - ay);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}
function inRing(x, y, x0, y0, x1, y1, r, w) {
  return inRoundRect(x, y, x0, y0, x1, y1, r) && !inRoundRect(x, y, x0 + w, y0 + w, x1 - w, y1 - w, Math.max(0.01, r - w));
}
// Two speech bubbles: a filled one (original text) and an outlined one (translation)
function foreground(x, y) {
  const back = inRoundRect(x, y, 0.15, 0.17, 0.62, 0.55, 0.08) || inTriangle(x, y, [0.22, 0.53], [0.36, 0.53], [0.2, 0.68]);
  const frontArea = inRoundRect(x, y, 0.34, 0.39, 0.87, 0.79, 0.08) || inTriangle(x, y, [0.66, 0.77], [0.8, 0.77], [0.82, 0.9]);
  const gap = inRoundRect(x, y, 0.3, 0.35, 0.91, 0.83, 0.11);
  const front = inRing(x, y, 0.38, 0.43, 0.83, 0.75, 0.06, 0.055)
    || (inTriangle(x, y, [0.69, 0.745], [0.79, 0.745], [0.8, 0.86]) && !inRoundRect(x, y, 0.43, 0.48, 0.78, 0.7, 0.03))
    || inRoundRect(x, y, 0.49, 0.54, 0.72, 0.585, 0.02) || inRoundRect(x, y, 0.49, 0.61, 0.66, 0.655, 0.02);
  if (front) return true;
  return back && !gap && !frontArea;
}

const C0 = [13, 148, 136]; // #0d9488
const C1 = [37, 99, 235]; // #2563eb

function render(size) {
  const buf = Buffer.alloc(size * size * 4);
  const S = 8;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let bg = 0;
      let fg = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const x = (px + (sx + 0.5) / S) / size;
          const y = (py + (sy + 0.5) / S) / size;
          if (inRoundRect(x, y, 0.02, 0.02, 0.98, 0.98, 0.22)) {
            bg++;
            if (foreground(x, y)) fg++;
          }
        }
      }
      const a = bg / (S * S);
      const f = bg ? fg / bg : 0;
      const t = Math.min(1, Math.max(0, ((px + 0.5) / size + (py + 0.5) / size) / 2));
      const base = C0.map((c, i) => c + (C1[i] - c) * t);
      const col = base.map((c) => Math.round(c * (1 - f) + 255 * f));
      const o = (py * size + px) * 4;
      buf[o] = col[0];
      buf[o + 1] = col[1];
      buf[o + 2] = col[2];
      buf[o + 3] = Math.round(a * 255);
    }
  }
  return png(size, buf);
}

for (const size of [16, 32, 48, 128]) {
  fs.writeFileSync(path.join(outDir, `icon${size}.png`), render(size));
  console.log(`icon${size}.png`);
}
