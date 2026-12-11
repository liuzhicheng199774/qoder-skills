#!/usr/bin/env python3
"""切点位置尺子（不靠 tblend 的 off-by-one 猜测）：
把成片按整帧抽出来（灰度缩到 1/4 只用于"找同一帧"，不用于读小字），
再拿每段母版的首帧/尾帧去成片里做最小平均差匹配，直接报"这段落在成片第几帧"。
用法：probe_cut_positions.py <成片mp4> <临时目录> <段1.mp4> <段2.mp4> ...
"""
import os, re, subprocess, sys
import numpy as np
from PIL import Image

VID, TMP = sys.argv[1], sys.argv[2]
SEGS = sys.argv[3:]
os.makedirs(TMP, exist_ok=True)

def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        print("命令失败：", " ".join(cmd), r.stderr[-400:])
        sys.exit(1)

def frames_of(p, outdir):
    os.makedirs(outdir, exist_ok=True)
    if not [x for x in os.listdir(outdir) if x.endswith(".pgm")]:
        run(["ffmpeg", "-v", "error", "-i", p, "-vf",
             "scale=344:192,format=gray", "-vsync", "0", os.path.join(outdir, "%05d.pgm")])
    return sorted(x for x in os.listdir(outdir) if x.endswith(".pgm"))

def load(p):
    return np.asarray(Image.open(p).convert("L"), dtype=np.float32)

full = [load(os.path.join(TMP, "f", x)) for x in frames_of(VID, os.path.join(TMP, "f"))]
print("成片帧数 = %d" % len(full))
F = np.stack(full)

def best_idx(img, lo, hi):
    d = np.abs(F[lo:hi] - img[None]).mean(axis=(1, 2))
    return int(np.argmin(d)) + lo, float(d.min())

cum = 0
bad = 0
for s in SEGS:
    n = int(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_frames",
                            "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", s],
                           capture_output=True, text=True).stdout.strip())
    d1, d2 = os.path.join(TMP, os.path.basename(s) + ".first"), os.path.join(TMP, os.path.basename(s) + ".last")
    run(["ffmpeg", "-v", "error", "-y", "-i", s, "-vf", "select=eq(n\\,0),scale=344:192,format=gray",
         "-vsync", "0", "-frames:v", "1", os.path.join(d1 + ".pgm")]) if not os.path.exists(d1 + ".pgm") else None
    run(["ffmpeg", "-v", "error", "-y", "-i", s, "-vf", "select=eq(n\\,%d),scale=344:192,format=gray" % (n - 1),
         "-vsync", "0", "-frames:v", "1", os.path.join(d2 + ".pgm")]) if not os.path.exists(d2 + ".pgm") else None
    f0, l0 = best_idx(load(d1 + ".pgm"), max(0, cum - 6), min(len(F), cum + 8))
    f1, l1 = best_idx(load(d2 + ".pgm"), max(0, cum + n - 8), min(len(F), cum + n + 6))
    ok = (f0 == cum) and (f1 == cum + n - 1)
    if not ok:
        bad += 1
    print("  %-22s 台账 %4d..%-4d(%3d帧)  实测首帧 %-4d(差%.1f) 末帧 %-4d(差%.1f)  %s"
          % (os.path.basename(s), cum, cum + n - 1, n, f0, l0, f1, l1, "OK" if ok else "✗ 漂"))
    cum += n
print("合计 %d 帧 · 漂的段数 %d" % (cum, bad))
sys.exit(1 if bad else 0)
