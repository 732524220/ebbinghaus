// 生成应用图标：
//   assets/icon.png —— 32×32 托盘图标
//   build/icon.ico  —— 256×256 应用/安装包图标
// 纯 Node 实现，不依赖 canvas / sharp，避免额外原生依赖。

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** 把数值限制在 0~1，用来做边缘抗锯齿 */
function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

/** 生成指定边长的绿色圆点 PNG */
function createPng(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const center = (size - 1) / 2;
  const radius = size * 0.44;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const distance = Math.hypot(x - center, y - center);
      const alpha = clamp01(radius - distance + 0.5);
      const offset = (y * size + x) * 4;
      pixels[offset] = 6;
      pixels[offset + 1] = 116;
      pixels[offset + 2] = 59;
      pixels[offset + 3] = Math.round(alpha * 255);
    }
  }

  // 逐行加 filter 字节（0 表示不滤波）
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    pixels.copy(raw, rowStart + 1, y * size * 4, (y + 1) * size * 4);
  }

  const crcTable = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let k = 0; k < 8; k += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    crcTable[n] = value;
  }

  const crc32 = (buffer) => {
    let crc = -1;
    for (const byte of buffer) {
      crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ -1) >>> 0;
  };

  const chunk = (type, payload) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(payload.length);
    const typeBuffer = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, payload])));
    return Buffer.concat([length, typeBuffer, payload, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 每通道 8 位
  ihdr[9] = 6; // RGBA

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** 把 PNG 包成单张 ICO（Windows Vista 起支持 PNG 压缩的图标） */
function createIco(png, size) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // 保留位
  header.writeUInt16LE(1, 2); // 类型：图标
  header.writeUInt16LE(1, 4); // 图片数量

  const entry = Buffer.alloc(16);
  entry[0] = size >= 256 ? 0 : size; // 宽度，0 表示 256
  entry[1] = size >= 256 ? 0 : size; // 高度
  entry[2] = 0; // 调色板数量
  entry[3] = 0; // 保留位
  entry.writeUInt16LE(1, 4); // 色彩平面
  entry.writeUInt16LE(32, 6); // 每像素位数
  entry.writeUInt32LE(png.length, 8); // 图像数据长度
  entry.writeUInt32LE(22, 12); // 数据偏移：6 + 16

  return Buffer.concat([header, entry, png]);
}

const trayPath = join(here, "..", "assets", "icon.png");
mkdirSync(dirname(trayPath), { recursive: true });
writeFileSync(trayPath, createPng(32));
console.log(`tray icon: ${trayPath}`);

const icoPath = join(here, "..", "build", "icon.ico");
mkdirSync(dirname(icoPath), { recursive: true });
writeFileSync(icoPath, createIco(createPng(256), 256));
console.log(`app icon: ${icoPath}`);
