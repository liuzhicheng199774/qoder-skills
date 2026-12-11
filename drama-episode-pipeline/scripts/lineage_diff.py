#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""血统尺（二采↔它自己那次一采是不是同一发）：两个 mp4 逐帧解码到 432x240 灰度，报定点 mean|diff|。
为什么要有它：二采「交两次」靠同 seed 同载荷复现同一发 take；只看文件名或哈希不算证据，
  像素才是。读数口径（EP2/EP3 已建立的账）：<3 = 同一发；>20 = 换了 take；中间 = 编码噪声带，肉眼裁图定案。
用法：python3 lineage_diff.py <A.mp4> <B.mp4> [帧号 ...]（不给帧号默认 12 48 96 144 180）
方向自检（铁律7，内置必跑）：① A↔A 必须 ~0；② 帧数不等直接拒并报错，绝不静默比到短的为止。
读的是 refine 目录里的 seg_XXXX_pre.mp4（864x480，refine 自己的 first-pass 片）对 在版一采 mp4。
"""
import subprocess
import sys

import numpy as np

W, H = 432, 240


def gray_frames(path):
    cmd = ['ffmpeg', '-v', 'error', '-i', path, '-vf', 'scale=%d:%d' % (W, H),
           '-pix_fmt', 'gray', '-f', 'rawvideo', '-']
    raw = subprocess.run(cmd, stdout=subprocess.PIPE).stdout
    per = W * H
    if len(raw) % per:
        raise SystemExit('✗ %s 解码字节数 %d 不是 %d 的整数倍 ⇒ 解码不完整，读数作废' % (path, len(raw), per))
    return np.frombuffer(raw, np.uint8).reshape(-1, per)


def diff(a, b, frames):
    out = []
    for f in frames:
        d = np.abs(a[f].astype(np.int16) - b[f].astype(np.int16)).mean()
        out.append((f, round(float(d), 3)))
    return out


def main():
    A, B = sys.argv[1], sys.argv[2]
    fr = [int(x) for x in sys.argv[3:]] or [12, 48, 96, 144, 180]
    a, b = gray_frames(A), gray_frames(B)
    print('帧数 A=%d B=%d' % (len(a), len(b)))
    # ① 方向自检：自己对自己必须 ~0（否则解码/对齐本身有 bug）
    s = diff(a, a, fr[:1])[0][1]
    print('自检 A↔A = %s（应 0.0）%s' % (s, '✓' if s == 0.0 else '✗ 尺子坏了，读数作废'))
    if len(a) != len(b):
        raise SystemExit('✗ 帧数不等 ⇒ 不是同一发规格（承接头/重采差异），血统尺不适用，别比')
    top = min(fr)
    if top >= len(a):
        raise SystemExit('✗ 请求帧号 %d 越界（只有 %d 帧）' % (top, len(a)))
    for f, d in diff(a, b, fr):
        verdict = '同一发' if d < 3 else ('换了 take' if d > 20 else '编码噪声带·需肉眼')
        print('  f%-4d mean|diff| = %7.3f  ⇒ %s' % (f, d, verdict))


main()
