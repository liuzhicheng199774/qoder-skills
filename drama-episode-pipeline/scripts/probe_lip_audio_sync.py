#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""口型—音频同步尺（判"换档/重采样有没有把唇形对到音轨外面去"）。
用法: /data/venv038/bin/python3 probe_lip_audio_sync.py <mp4> <rect=x,y,w,h>
两路信号：音频=16k 逐声道取能量、50ms 窗 RMS；唇部=ROI 内"暗腔面积"(张口=暗区变大) + ROI 帧间运动能量。
输出：各自与音频包络互相关的最优滞后（帧）与相关系数。
方向自检（必做，否则不许下结论）：把音轨人为延迟 10 帧再测一次，最优滞后必须朝对应方向移动 ~10 帧。
"""
import subprocess
import sys

import numpy as np

FPS = 24.0
BIN = 0.05  # 50ms


def audio_env(mp4):
    p = subprocess.run(["ffmpeg", "-v", "error", "-i", mp4, "-ac", "2", "-ar", "16000",
                        "-f", "s16le", "-"], capture_output=True)
    a = np.frombuffer(p.stdout, np.int16).astype(np.float32) / 32768.0
    a = a.reshape(-1, 2)
    n = int(round(a.shape[0] / 16000.0 / BIN))
    out = np.zeros(n, np.float32)
    for i in range(n):
        seg = a[int(i * BIN * 16000):int((i + 1) * BIN * 16000)]
        if len(seg):
            out[i] = float(np.sqrt((seg ** 2).mean()))
    return out


def mouth_sig(mp4, rect):
    x, y, w, h = rect
    cmd = ["ffmpeg", "-v", "error", "-i", mp4, "-vf", "crop=%d:%d:%d:%d" % (w, h, x, y),
           "-f", "image2pipe", "-vcodec", "ppm", "-"]
    pr = subprocess.Popen(cmd, stdout=subprocess.PIPE)
    buf, dark, mot = b"", [], []
    prev = None
    while True:
        j = buf.find(b"P6\n")
        while j < 0:
            chunk = pr.stdout.read(1 << 16)
            if not chunk:
                return np.asarray(dark, np.float32), np.asarray(mot, np.float32)
            buf += chunk
            j = buf.find(b"P6\n")
        hdr = buf[j:j + 40].split(b"\n")
        W, H = int(hdr[1].split()[0]), int(hdr[1].split()[1])
        need = j + len(hdr[0]) + 1 + len(hdr[1]) + 1 + len(hdr[2]) + 1 + W * H * 3
        while len(buf) < need:
            chunk = pr.stdout.read(1 << 20)
            if not chunk:
                return np.asarray(dark, np.float32), np.asarray(mot, np.float32)
            buf += chunk
        start = need - W * H * 3
        g = np.frombuffer(buf[start:need], np.uint8).reshape(H, W, 3).astype(np.float32)
        yv = 0.299 * g[:, :, 0] + 0.587 * g[:, :, 1] + 0.114 * g[:, :, 2]
        dark.append(float((yv < 70.0).sum()))
        mot.append(0.0 if prev is None else float(np.abs(yv - prev).mean()))
        prev = yv
        buf = buf[need:]


def to_bins(sig):
    k = int(round(1.0 / (BIN * FPS)))
    n = len(sig) // k
    return np.asarray([sig[i * k:(i + 1) * k].mean() for i in range(n)], np.float32)


def z(s):
    s = s - s.mean()
    return s / max(float(np.sqrt((s * s).sum())), 1e-9)


def xcorr(env, sig, maxlag=14):
    m = min(len(env), len(sig))
    env, sig = z(env[:m]), z(sig[:m])
    best = (None, -9.0)
    for L in range(-maxlag, maxlag + 1):
        r = float((np.roll(env, L) * sig).sum())
        if r > best[1]:
            best = (L, r)
    return best


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    mp4, rect = sys.argv[1], tuple(int(v) for v in sys.argv[2].split(","))
    env = audio_env(mp4)
    dk, mt = mouth_sig(mp4, rect)
    dkb, mtb = to_bins(dk), to_bins(mt)
    print("文件 %s" % mp4)
    print("  音频包络 %d 窗 · 唇暗腔 %d 帧→%d 窗 · 运动 %d 窗" % (len(env), len(dk), len(dkb), len(mtb)))
    for name, sig in (("唇暗腔面积", dkb), ("ROI 运动能量", mtb)):
        L, r = xcorr(env, sig)
        print("  %-10s vs 音频  最优滞后=%+d 帧（%+.2fs）  r=%.3f  零滞后 r=%.3f"
              % (name, L, L / FPS, r, float((z(env[:min(len(env), len(sig))]) * z(sig[:min(len(env), len(sig))])).sum())))


main()
