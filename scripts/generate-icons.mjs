/**
 * Zero-dependency PNG icon generator for RailEQ PWA (192x192, 512x512, 180x180)
 * Renders a crisp Navy + Gold "EQ" monogram crest using Node's built-in zlib.
 */
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

// 5x7 crisp bitmap font for E and Q
const GLYPH_E = [
  '11111',
  '10000',
  '10000',
  '11110',
  '10000',
  '10000',
  '11111'
];
const GLYPH_Q = [
  '01110',
  '10001',
  '10001',
  '10001',
  '10101',
  '10010',
  '01101'
];

function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const setPx = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const idx = (y * size + x) * 4;
    buf[idx] = r;
    buf[idx + 1] = g;
    buf[idx + 2] = b;
    buf[idx + 3] = a;
  };

  // Navy diagonal gradient background
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const t = (x + y) / (2 * size);
      const r = Math.round(20 - t * 9);
      const g = Math.round(50 - t * 22);
      const b = Math.round(74 - t * 31);
      setPx(x, y, r, g, b, 255);
    }
  }

  // Subtle gold inner border
  const pad = Math.round(size * 0.08);
  const bw = Math.max(2, Math.round(size * 0.02));
  for (let y = pad; y < size - pad; y++) {
    for (let x = pad; x < size - pad; x++) {
      const onBorder =
        x < pad + bw || x >= size - pad - bw || y < pad + bw || y >= size - pad - bw;
      if (onBorder) setPx(x, y, 212, 168, 76, 255);
    }
  }

  // Draw EQ glyphs in gold
  const scale = Math.floor(size * 0.058);
  const totalW = (5 + 2 + 5) * scale;
  const totalH = 7 * scale;
  const ox = Math.floor((size - totalW) / 2);
  const oy = Math.floor((size - totalH) / 2) - Math.round(size * 0.03);

  const drawGlyph = (glyph, gxOffset) => {
    for (let r = 0; r < glyph.length; r++) {
      for (let c = 0; c < glyph[r].length; c++) {
        if (glyph[r][c] === '1') {
          for (let dy = 0; dy < scale; dy++) {
            for (let dx = 0; dx < scale; dx++) {
              const px = ox + (gxOffset + c) * scale + dx;
              const py = oy + r * scale + dy;
              const grad = (py - oy) / totalH;
              setPx(
                px,
                py,
                Math.round(234 - grad * 38),
                Math.round(196 - grad * 46),
                Math.round(112 - grad * 52),
                255
              );
            }
          }
        }
      }
    }
  };

  drawGlyph(GLYPH_E, 0);
  drawGlyph(GLYPH_Q, 7);

  // Gold rail bar underneath
  const barY = oy + totalH + Math.round(size * 0.075);
  const barH = Math.max(3, Math.round(size * 0.025));
  for (let y = barY; y < barY + barH; y++) {
    for (let x = ox; x < ox + totalW; x++) {
      setPx(x, y, 212, 168, 76, 255);
    }
  }

  // Green verified dot at top-right inside frame
  const cx = Math.round(size * 0.78);
  const cy = Math.round(size * 0.22);
  const rad = Math.round(size * 0.075);
  for (let y = cy - rad; y <= cy + rad; y++) {
    for (let x = cx - rad; x <= cx + rad; x++) {
      const dist = Math.hypot(x - cx, y - cy);
      if (dist <= rad) setPx(x, y, 22, 163, 74, 255);
    }
  }

  return encodePng(size, size, buf);
}

const outDir = path.resolve('e:\\try\\EQ tracker\\assets');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon-192.png'), renderIcon(192));
fs.writeFileSync(path.join(outDir, 'icon-512.png'), renderIcon(512));
fs.writeFileSync(path.join(outDir, 'apple-touch-icon.png'), renderIcon(180));
console.log('Generated PWA icons: icon-192.png, icon-512.png, apple-touch-icon.png');
