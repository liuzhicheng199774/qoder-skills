#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""两档二采的"表演时序"对照尺：resample 档（refine/upscale）会重采样，
不只看清晰度，必须量它有没有把动作/口型的时刻挪走——音轨是同一份，画面挪了=口型错位。
用法: /data/venv038/bin/python3 probe_refmode_motion.py <A.mp4> <B.mp4> [rect=x,y,w,h]
输出：①同帧内容差 MAD（越大=两档不是同一次表演）②ROI 运动能量互相关的最优滞后与相关系数
     ③运动能量峰值时刻表（逐峰对表，直接看第几帧的动作挪到了第几帧）
前提：同画布同帧数；帧数不等 fail-closed 退出。"""
import subprocess
import sys

import numpy as np


def roi_frames(mp4, rect):
    x, y, w, h = rect
    cmd = ["ffmpeg", "-v", "error", "-i", mp4, "-vf",
           "crop=%d:%d:%d:%d" % (w, h, x, y), "-f", "image2pipe", "-vcodec", "ppm", "-"]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE)
    buf, vals = b"", []
    while True:
        j = buf.find(b"P6\n")
        while j < 0:
            chunk = p.stdout.read(1 << 16)
            if not chunk:
                return np.asarray(vals, np.float32)
            buf += chunk
            j = buf.find(b"P6\n")
        hdr = buf[j:j + 40].split(b"\n")
        W, H = int(hdr[1].split()[0]), int(hdr[1].split()[1])
        need = j + len(hdr[0]) + 1 + len(hdr[1]) + 1 + len(hdr[2]) + 1 + W * H * 3
        while len(buf) < need:
            chunk = p.stdout.read(1 << 20)
            if not chunk:
                return np.asarray(vals, np.float32)
            buf += chunk
        start = need - W * H * 3
        g = np.frombuffer(buf[start:need], np.uint8).reshape(H, W, 3).astype(np.float32)
        vals.append(0.299 * g[:, :, 0] + 0.587 * g[:, :, 1] + 0.114 * g[:, :, 2])
        buf = buf[need:]


def peaks(sig, k=8):
    """局部极大值（不含边界），按强度取前 k 个，返回帧号升序。"""
    idx = [i for i in range(1, len(sig) - 1) if sig[i] >= sig[i - 1] and sig[i] > sig[i + 1]]
    if not idx:
        return []
    idx.sort(key=lambda i: -sig[i])
    return sorted(idx[:k])


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    rect = tuple(int(v) for v in sys.argv[3].split(",")) if len(sys.argv) > 3 else (880, 160, 220, 180)
    a = roi_frames(sys.argv[1], rect)
    b = roi_frames(sys.argv[2], rect)
    if len(a) != len(b):
        print("对照作废：帧数 %d != %d" % (len(a), len(b)))
        sys.exit(3)
    n = len(a)
    mad = np.array([np.abs(a[i] - b[i]).mean() for i in range(n)])
    mot_a = np.concatenate([[0.0], np.array([np.abs(a[i] - a[i - 1]).mean() for i in range(1, n)])])
    mot_b = np.concatenate([[0.0], np.array([np.abs(b[i] - b[i - 1]).mean() for i in range(1, n)])])

    def z(s):
        s = s - s.mean()
        d = np.sqrt((s * s).sum())
        return s / max(d, 1e-9)

    za, zb = z(mot_a), z(mot_b)
    best = max(range(-12, 13), key=lambda L: float((np.roll(za, L) * zb).sum()))
    corr0 = float((za * zb).sum())
    corr_best = float((np.roll(za, best) * zb).sum())
    print("ROI %s · 帧 %d" % (str(rect), n))
    print("  同帧内容差 MAD      中位=%.2f  p90=%.2f  最大=%.2f@f%d（0-255 刻度；<6≈同一次表演只换清晰度）"
          % (np.median(mad), np.percentile(mad, 90), mad.max(), int(np.argmax(mad))))
    print("  运动能量相关(零滞后) r=%.3f" % corr0)
    print("  最优滞后            %+d 帧（B 相对 A 挪了这么多）r=%.3f" % (best, corr_best))
    pa, pb = peaks(mot_a), peaks(mot_b)
    print("  A 运动峰帧号        " + " ".join(str(v) for v in pa))
    print("  B 运动峰帧号        " + " ".join(str(v) for v in pb))
    if pa and pb and len(pa) == len(pb):
        print("  逐峰位移            " + " ".join("%+d" % (q - p) for p, q in zip(pa, pb)))


main()
