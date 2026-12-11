#!/usr/bin/env python3
# refine 到底加没加出细节——尺子必须同网格比，且对照组要选对：
#   跨网格比（1376 native vs 864 native）无效：同一物体在 1.0MP 占 1.59 倍像素，
#   逐像素拉普拉斯天然变小（实测 refined 2.3 < 一采 4.0 就是这个假象）。
#   正确对照 = 一采插值放大到 1376x768（纯插值能有的锐度）vs refined 1376x768。
#   refined > 插值对照 ⇒ refine 真加出了插值给不了的细节；≈ ⇒ refine 只是放大。
import subprocess
import numpy as np

D = "/data/ComfyUI-0.38/output/minimax_seg_export/20261027_001653"
P7 = "/data/ComfyUI-0.38/output/minimax_seg_export/20261026_230102"
P8 = "/data/ComfyUI-0.38/output/minimax_seg_export/20261026_233822"
SEGS = [(0, "SEG-4", P7), (1, "SEG-4B", P7), (3, "SEG-6", P8)]
UP = "1376:768:flags=lanczos"


def gray(f):
    fl = f.astype(np.float32)
    return 0.299 * fl[:, :, 0] + 0.587 * fl[:, :, 1] + 0.114 * fl[:, :, 2]


def lap_med(g):
    d = (g[:, :-2] + g[:, 2:] - 2 * g[:, 1:-1]) ** 2
    e = (g[:-2, :] + g[2:, :] - 2 * g[1:-1, :]) ** 2
    k = np.minimum(d.shape, e.shape)
    return float(np.median(d[:k[0], :k[1]] + e[:k[0], :k[1]]))


def scan(mp4, scale=None):
    cmd = ["ffmpeg", "-v", "error", "-i", mp4]
    if scale:
        cmd += ["-vf", "scale=%s" % scale]
    p = subprocess.Popen(cmd + ["-f", "image2pipe", "-vcodec", "ppm", "-"], stdout=subprocess.PIPE)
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
        a = np.frombuffer(buf[start:need], np.uint8).reshape(h, w, 3)
        vals.append(lap_med(gray(a)))
        buf = buf[need:]


print("同网格（1376x768）拉普拉斯中位：refined vs 一采 lanczos 放大对照")
for idx, name, pdir in SEGS:
    r = "%s/seg_%04d.mp4" % (D, idx)
    first = "%s/seg_%04d.mp4" % (pdir, idx)
    ref = scan(r)
    ctrl = scan(first, UP)
    if len(ref) != len(ctrl):
        print("=== %s 帧数不等 %d/%d，对照作废" % (name, len(ref), len(ctrl)))
        continue
    per = [a / max(b, 1e-6) for a, b in zip(ref, ctrl)]
    print("=== %-7s refined %.2f | 插值对照 %.2f | 增益 %.2fx（逐帧中位 %.2fx）  帧 %d  refined min/max %.2f/%.2f  %s" % (
        name, np.median(ref), np.median(ctrl), np.median(ref) / max(np.median(ctrl), 1e-6),
        np.median(per), len(ref), min(ref), max(ref),
        "refine 真加细节" if np.median(ref) > 1.05 * np.median(ctrl) else "≈插值，refine 没加出细节"))
