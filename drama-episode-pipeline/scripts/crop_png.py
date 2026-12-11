#!/usr/bin/env python3
"""零-GPU 局部放大：从一张全分辨率帧里按框裁出若干块、放大后竖排成一张条带。

为什么要有它：接触表每格只有几百像素，烧字、手指数量、镜片反光颜色、瓶标这种小目标
在整张缩略图上是看不到的（自己的规矩：多子图大图必须裁到 4-6 倍逐张看）。
这里不吃 ffmpeg、不吃 GPU，直接 PIL 读 png，所以服务正在跑 GPU 任务时也能并行用。

用法：crop_png.py <输入.png> <输出.png> <放大倍数> <x,y,w,h> [<x,y,w,h> ...]
坐标按输入图的实际像素写。
"""
import sys
from PIL import Image

if len(sys.argv) < 5:
    print(__doc__)
    sys.exit(2)

src, dst = sys.argv[1], sys.argv[2]
mag = int(sys.argv[3])
boxes = []
for a in sys.argv[4:]:
    x, y, w, h = [int(v) for v in a.split(",")]
    boxes.append((x, y, w, h))

im = Image.open(src).convert("RGB")
W, H = im.size
crops = []
for (x, y, w, h) in boxes:
    x0 = max(0, min(W - 1, x)); y0 = max(0, min(H - 1, y))
    x1 = max(x0 + 1, min(W, x0 + w)); y1 = max(y0 + 1, min(H, y0 + h))
    c = im.crop((x0, y0, x1, y1))
    c = c.resize((c.width * mag, c.height * mag), Image.LANCZOS)
    crops.append(c)

gap = 8
w = max(c.width for c in crops)
h = sum(c.height for c in crops) + gap * (len(crops) - 1)
out = Image.new("RGB", (w, h), (255, 255, 255))
yy = 0
for c in crops:
    out.paste(c, (0, yy))
    yy += c.height + gap
out.save(dst)
print(f"✓ {dst} {out.size} 来自 {src} {im.size} · {len(crops)} 块 ×{mag}")
