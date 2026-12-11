#!/usr/bin/env python3
# SEG-4B 口型尺子：逐帧量"下脸暗区面积"（口腔内暗部），
# 方向自检 = 已知说话窗（台词 0.75–1.75s ⇒ 帧 18–42）必须显著高于其后窗口；
# 若其后窗只是小幅抖动（无 3–5Hz 振荡）⇒ 判"静默唇动"为可接受，否则判口型对不上。
import subprocess, sys
import numpy as np

MP4 = sys.argv[1]
RX, RY, RW, RH = (int(v) for v in (sys.argv[2:6] if len(sys.argv) > 5 else (380, 200, 100, 60)))


def iter_frames(mp4):
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-i", mp4, "-f", "image2pipe",
                          "-vcodec", "ppm", "-"], stdout=subprocess.PIPE)
    buf = b""
    while True:
        j = buf.find(b"P6\n")
        while j < 0:
            ch = p.stdout.read(1 << 16)
            if not ch:
                return
            buf += ch
            j = buf.find(b"P6\n")
        hdr = buf[j:j + 40].split(b"\n")
        w, h = int(hdr[1].split()[0]), int(hdr[1].split()[1])
        need = j + len(hdr[0]) + 1 + len(hdr[1]) + 1 + len(hdr[2]) + 1 + w * h * 3
        while len(buf) < need:
            ch = p.stdout.read(1 << 20)
            if not ch:
                return
            buf += ch
        s = need - w * h * 3
        yield np.frombuffer(buf[s:need], np.uint8).reshape(h, w, 3).copy()
        buf = buf[need:]


vals = []
for f in iter_frames(MP4):
    g = (0.299 * f[:, :, 0] + 0.587 * f[:, :, 1] + 0.114 * f[:, :, 2])[RY:RY + RH, RX:RX + RW]
    vals.append(float((g < 70).sum()))
v = np.array(vals)
print("帧数 %d  暗区面积 中位 %.0f  min %.0f max %.0f" % (len(v), np.median(v), v.min(), v.max()))
sp = v[18:43]
af = v[50:]
print("台词窗(18-42) 均值 %.0f  |  其后(50-末) 均值 %.0f  比 %.2f   %s" % (
    sp.mean(), af.mean(), sp.mean() / max(af.mean(), 1e-6),
    "方向自检过（台词窗更高）" if sp.mean() > af.mean() * 1.15 else "!! 方向自检红：尺子或框不对"))
d = np.diff(af)
print("其后窗 逐帧变化：std/均值 = %.3f   相邻帧差>2px 的帧占比 %.0f%%   过零率(相对均值) %.2f/帧" % (
    d.std() / max(af.mean(), 1e-6), 100 * np.mean(np.abs(d) > 2),
    np.mean(np.abs(np.sign(af - af.mean())[1:] - np.sign(af - af.mean())[:-1]) == 2) / 2))
for i in range(0, len(v), 6):
    print("   f%03d %5.0f %s" % (i, v[i], "#" * int(min(v[i] / 3, 60))))
