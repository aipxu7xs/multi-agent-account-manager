/**
 * PNG 逐像素差异（零依赖，只用 node:zlib）
 *
 *   node scripts/gallery/diff.mjs a.png b.png
 *
 * 输出：差异像素数、占比、包围盒。用于判断"这次改动到底是零视觉变更，
 * 还是只有预期区域变了"——比哈希相等更有用，哈希会把 1px 的抗锯齿差异
 * 和真正的布局塌陷混为一谈。
 */

import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("不是 PNG");
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  const idat = [];
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + len;
  }
  if (bitDepth !== 8) throw new Error(`只支持 8bit，实际 ${bitDepth}`);
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`不支持的颜色类型 ${colorType}`);

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(height * stride);

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const cur = out.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;

    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= channels ? prev[x - channels] : 0;
      const v = line[x];
      let val;
      switch (filter) {
        case 0:
          val = v;
          break;
        case 1:
          val = v + a;
          break;
        case 2:
          val = v + b;
          break;
        case 3:
          val = v + ((a + b) >> 1);
          break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          val = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default:
          throw new Error(`未知 filter ${filter}`);
      }
      cur[x] = val & 0xff;
    }
  }
  return { width, height, channels, pixels: out };
}

const [fileA, fileB] = process.argv.slice(2);
if (!fileA || !fileB) {
  console.error("用法: node scripts/gallery/diff.mjs a.png b.png");
  process.exit(1);
}

const a = decodePng(readFileSync(fileA));
const b = decodePng(readFileSync(fileB));

if (a.width !== b.width || a.height !== b.height) {
  console.log(
    JSON.stringify({ same: false, reason: "尺寸不同", a: [a.width, a.height], b: [b.width, b.height] })
  );
  process.exit(0);
}

let diff = 0;
let minX = Infinity;
let minY = Infinity;
let maxX = -1;
let maxY = -1;

for (let y = 0; y < a.height; y += 1) {
  for (let x = 0; x < a.width; x += 1) {
    const ia = (y * a.width + x) * a.channels;
    const ib = (y * b.width + x) * b.channels;
    let differs = false;
    // 允许 ±1 的抗锯齿/子像素噪声，避免把无关噪点当回归
    for (let c = 0; c < Math.min(a.channels, 3); c += 1) {
      if (Math.abs(a.pixels[ia + c] - b.pixels[ib + c]) > 1) {
        differs = true;
        break;
      }
    }
    if (differs) {
      diff += 1;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
}

const total = a.width * a.height;
console.log(
  JSON.stringify({
    same: diff === 0,
    size: [a.width, a.height],
    diffPixels: diff,
    ratio: +(diff / total).toFixed(6),
    bbox: diff === 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
  })
);
