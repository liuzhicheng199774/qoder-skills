#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""两档二采对照尺（upscale vs latent_upscale 这类"同画布换档"的判定）。
用法: /data/venv038/bin/python3 probe_refmode_compare.py <A.mp4> <B.mp4> [rect=x,y,w,h] [prefix]
前提：A/B 必须同画布同帧数（跨网格直接比锐度必假报，见 probe_b2_sharp.py 的账）。
输出三件事：①逐帧拉普拉斯中位（锐度，只做相对参考，量不出字形错）
          ②全帧均值亮度漂移（内容漂移/曝光跑偏，>1%% 要点名）
          ③可选 rect 裁区 4x 成对图（接触面/唇形/手，肉眼定案用）
fail-closed：帧数不等即整份作废退出。"""
import subprocess
import sys

import numpy as np


def frames(mp4):
    cmd = ["ffmpeg", "-v", "error", "-i", mp4, "-f", "image2pipe", "-vcodec", "ppm", "-"]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE)
    buf, vals = b"", []
    while True:
        j = buf.find(b"P6\n")
        while j < 0:
            chunk = p.stdout.read(1 << 16)
            if not chunk:
                return vals
            buf += chunk
            j = buf.find(b"P6\n")
        hdr = buf[j:j + 40].split(b"\n")
        w, h = int(hdr[1].split()[0]), int(hdr[1].split()[1])
        need = j + len(hdr[0]) + 1 + len(hdr[1]) + 1 + len(hdr[2]) + 1 + w * h * 3
        while len(buf) < need:
            chunk = p.stdout.read(1 << 20)
            if not chunk:
                return vals
            buf += chunk
        start = need - w * h * 3
        g = np.frombuffer(buf[start:need], np.uint8).reshape(h, w, 3)
        fl = g.astype(np.float32)
        y = 0.299 * fl[:, :, 0] + 0.587 * fl[:, :, 1] + 0.114 * fl[:, :, 2]
        d = (y[:, :-2] + y[:, 2:] - 2 * y[:, 1:-1]) ** 2
        e = (y[:-2, :] + y[2:, :] - 2 * y[1:-1, :]) ** 2
        k = np.minimum(d.shape, e.shape)
        vals.append((float(np.median(d[:k[0], :k[1]] + e[:k[0], :k[1]])), float(y.mean())))
        buf = buf[need:]


def crop_pair(a, b, rect, prefix, ns):
    x, y, w, h = rect
    outs = []
    for tag, mp4 in (("A", a), ("B", b)):
        for n in ns:
            o = "%s_%s_f%04d.png" % (prefix, tag, n)
            # 一帧一条命令：select 输出按帧号升序，多帧写一条会让标签错位
            vf = "select=eq(n\\," + str(n) + ")," + "crop=" + ":".join(str(v) for v in (w, h, x, y))
            vf += ",scale=iw*4:ih*4:flags=lanczos"
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", mp4, "-vf", vf,
                            "-vsync", "0", "-frames:v", "1", o], check=True)
            outs.append(o)
    return outs


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    a, b = sys.argv[1], sys.argv[2]
    rect = None
    if len(sys.argv) > 3:
        rect = tuple(int(v) for v in sys.argv[3].split(","))
        assert len(rect) == 4, "rect 要 x,y,w,h 四个数"
    prefix = sys.argv[4] if len(sys.argv) > 4 else "cmp"
    va, vb = frames(a), frames(b)
    if len(va) != len(vb):
        print("对照作废：帧数 %d != %d" % (len(va), len(vb)))
        sys.exit(3)
    la = np.array([v[0] for v in va])
    lb = np.array([v[0] for v in vb])
    ma = np.array([v[1] for v in va])
    mb = np.array([v[1] for v in vb])
    n = len(va)
    wd = int(np.argmin(lb - la))
    ratio = lb / np.maximum(la, 1e-6)
    print("帧 %d · 两文件按同画布对待（不同画布请勿用本尺）" % n)
    print("  A=%s\n  B=%s" % (a, b))
    print("  锐度(拉普拉斯中位)  A=%.2f  B=%.2f  B/A=%.3f" % (np.median(la), np.median(lb), np.median(lb) / max(np.median(la), 1e-6)))
    print("  逐帧锐度比 B/A      中位=%.3f  p10=%.3f  p90=%.3f" % tuple(np.percentile(ratio, [50, 10, 90])))
    drift = (mb - ma) / np.maximum(ma, 1e-6)
    print("  均值亮度漂移        中位=%+.3f%%  最大=%.3f%%@f%d  超1%%的帧 %d/%d"
          % (np.median(drift) * 100, np.abs(drift).max() * 100, int(np.argmax(np.abs(drift))),
             int((np.abs(drift) > 0.01).sum()), n))
    print("  锐度掉得最多的一帧  f%d  A=%.2f B=%.2f（肉眼优先看这里）" % (wd, la[wd], lb[wd]))
    if rect:
        ns = sorted(set([int(n * 0.15), int(n * 0.45), int(n * 0.75), wd, n - 2]))
        ns = [v for v in ns if 0 <= v < n]
        print("  成对裁图(4x) -> " + " ".join(crop_pair(a, b, rect, prefix, ns)))


main()
