// QC 后处理：把资产表里多出来的子图用纯白矩形盖掉。
// 依据：五视图"只出五张"这条在 9 轮里失守 3 次（r4/r8/r9），且每次多出的位置不同，
// 判定为模型在横排资产表上的能力边界而不是措辞问题，所以张数不再靠重抽解决。
// 只做"删除"不做"跨版本拼接"——不同 seed 的脸不一样，把上一版的特写贴过来会制造新的跨视图不一致。
// 用法：node qc_patch.mjs <输入png> <输出png> x,y,w,h [x,y,w,h ...]
import fs from 'node:fs';
import zlib from 'node:zlib';

const crcTable = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
function crc32(buf) { let c = -1; for (const b of buf) c = (c >>> 8) ^ crcTable[(c ^ b) & 0xff]; return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function decode(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG');
  let p = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p); const type = buf.toString('ascii', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === 'IDAT') idat.push(Buffer.from(data));
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8 || interlace !== 0) throw new Error(`暂只支持 8bit 非隔行，实际 depth=${depth} interlace=${interlace}`);
  const ch = ctype === 6 ? 4 : ctype === 2 ? 3 : ctype === 0 ? 1 : (() => { throw new Error(`不支持的 colortype ${ctype}`); })();
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const px = Buffer.alloc(h * stride);
  let q = 0;
  for (let y = 0; y < h; y++) {
    const ft = raw[q++];
    const row = raw.subarray(q, q + stride); q += stride;
    const cur = px.subarray(y * stride), prev = y ? px.subarray((y - 1) * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0, b = prev ? prev[x] : 0, c = prev && x >= ch ? prev[x - ch] : 0;
      let v = row[x];
      if (ft === 1) v += a; else if (ft === 2) v += b; else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += (pa <= pb && pa <= pc) ? a : pb <= pc ? b : c; }
      cur[x] = v & 0xff;
    }
  }
  return { w, h, ch, px };
}
function encode(w, h, ch, px) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = ch === 4 ? 6 : ch === 3 ? 2 : 0;
  const stride = w * ch, out = Buffer.alloc(h * (stride + 1));
  for (let y = 0; y < h; y++) { out[y * (stride + 1)] = 0; px.copy(out, y * (stride + 1) + 1, y * stride, (y + 1) * stride); }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(out, { level: 6 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const [, , IN, OUT, ...REST] = process.argv;
if (!IN) { console.error('用法1(抹白): node qc_patch.mjs <in.png> <out.png> x,y,w,h [...]'); console.error('用法2(找子图边界): node qc_patch.mjs <in.png> --scan [y0,y1]'); process.exit(2); }
const src = decode(fs.readFileSync(IN));
const { w, h, ch, px } = src;

if (OUT === '--scan') {
  // 按列统计指定纵向区间内的非白像素数，连续段＝一张子图。用来客观定位"多出来的第六张"，不靠目测估坐标。
  let y0 = 0, y1 = h;
  if (REST.length) { const p = REST[0].split(',').map(Number); y0 = Number.isFinite(p[0]) ? p[0] : 0; y1 = Number.isFinite(p[1]) ? p[1] : h; }
  y1 = Math.min(h, y1);
  const ink = [];
  for (let x = 0; x < w; x++) {
    let c = 0;
    for (let y = y0; y < y1; y++) {
      const o = (y * w + x) * ch;
      if (px[o] < 246 || px[o + 1] < 246 || px[o + 2] < 246) c++;
    }
    ink.push(c);
  }
  const th = Math.max(2, Math.round((y1 - y0) * 0.02));
  const bands = [];
  let s = -1;
  for (let x = 0; x <= w; x++) {
    const on = x < w && ink[x] >= th;
    if (on && s < 0) s = x;
    if (!on && s >= 0) { if (x - s >= 24) bands.push([s, x - 1, x - s]); s = -1; }
  }
  console.log(`扫描带 y=${y0}..${y1} · 阈值 ${th} 行/列 · 找到 ${bands.length} 个横向分段：`);
  bands.forEach(([a, b, n], i) => console.log(`  #${i + 1}  x=${a}..${b}  宽 ${n}   → 裁切矩形可写 ${a},${y0},${n},${y1 - y0}`));
  process.exit(0);
}

// 约定与 qc_crop 一致：每个矩形是一个参数 "x,y,w,h"
// 另一种用法：`--blend` 把矩形按"同列的上一行/下一行"竖向线性插值填掉（不是涂白）。
//   为什么需要：药瓶/文件夹标签这类贴在带明暗过渡的曲面上的伪文字，涂纯白会留一块发亮的补丁，
//   模型照着参考图学出来就是一块高光；插值保留了横向明暗，只在原地抹掉字。
if (REST[0] === '--blend') {
  const RECTS = REST.slice(1).map(r => r.split(',').map(Number));
  if (!RECTS.length || RECTS.some(r => r.length !== 4 || r.some(v => !Number.isFinite(v)))) {
    console.error('用法: node qc_patch.mjs <in.png> <out.png> --blend x,y,w,h [...]'); process.exit(2);
  }
  let n = 0;
  for (const [x0, y0, rw, rh] of RECTS) {
    const xe = Math.min(w - 1, x0 + rw - 1), ye = Math.min(h - 1, y0 + rh - 1);
    const up = Math.max(0, y0 - 1), dn = Math.min(h - 1, ye + 1);
    if (dn - up < 2) { console.error(`矩形 ${x0},${y0},${rw},${rh} 上下没有可采的干净行`); process.exit(2); }
    for (let y = Math.max(0, y0); y <= ye; y++) {
      const t = (y - up) / (dn - up);
      for (let x = Math.max(0, x0); x <= xe; x++) {
        const ao = (up * w + x) * ch, bo = (dn * w + x) * ch, o = (y * w + x) * ch;
        // ±1.5 的抖动：整块一模一样的插值在放大后是一条条纹，看着像后期贴的
        const j = ((x * 7 + y * 13) % 5) - 2;
        for (let k = 0; k < ch; k++) px[o + k] = Math.max(0, Math.min(255, Math.round(px[ao + k] * (1 - t) + px[bo + k] * t) + (k < 3 ? j : 0)));
        n++;
      }
    }
  }
  fs.writeFileSync(OUT, encode(w, h, ch, px));
  console.log(`✓ 插值抹平 ${RECTS.length} 块 · ${n} 像素 · ${w}x${h} · ${OUT}`);
  process.exit(0);
}

const RECTS = REST.map(r => r.split(',').map(Number));
if (!RECTS.length || RECTS.some(r => r.length !== 4 || r.some(v => !Number.isFinite(v)))) {
  console.error('用法: node qc_patch.mjs <in.png> <out.png> x,y,w,h [x,y,w,h ...]'); process.exit(2);
}
const white = ch === 4 ? [255, 255, 255, 255] : ch === 3 ? [255, 255, 255] : [255];
let n = 0;
for (const [x0, y0, rw, rh] of RECTS) {
  const xe = Math.min(w, x0 + rw), ye = Math.min(h, y0 + rh);
  for (let y = Math.max(0, y0); y < ye; y++)
    for (let x = Math.max(0, x0); x < xe; x++) {
      const o = (y * w + x) * ch;
      for (let k = 0; k < ch; k++) px[o + k] = white[k];
      n++;
    }
}
fs.writeFileSync(OUT, encode(w, h, ch, px));
console.log(`✓ 抹白 ${RECTS.length} 块 · ${n} 像素 · ${w}x${h} · ${OUT}`);
