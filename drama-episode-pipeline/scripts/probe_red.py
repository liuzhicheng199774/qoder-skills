#!/usr/bin/env python
# 全时间轴红点探针：逐帧数"高饱和红"像素与质心，定位红灯拍
import sys, glob, os
from PIL import Image
d = sys.argv[1]
files = sorted(glob.glob(os.path.join(d, "f_*.png")))
step = 0.5
for i, fp in enumerate(files):
    im = Image.open(fp).convert("RGB")
    w, h = im.size
    px = im.load()
    n = 0; sx = 0; sy = 0
    minx = w; miny = h; maxx = -1; maxy = -1
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            r, g, b = px[x, y]
            if r > 120 and r - g > 60 and r - b > 60:
                n += 1; sx += x; sy += y
                minx = min(minx, x); maxx = max(maxx, x)
                miny = min(miny, y); maxy = max(maxy, y)
    t = i * step
    c = f"({sx/n/w:.2f},{sy/n/h:.2f}) box=({minx},{miny},{maxx},{maxy})" if n else "-"
    print(f"{t:6.2f}s {os.path.basename(fp)} red={n:5d} centroid={c}")
