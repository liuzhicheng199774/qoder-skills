#!/usr/bin/env python3
"""成片帧精确自检：
1) 视频包 pts 间隔必须全是 1/24（偏差 >0.5ms 就把位置报出来）⇒ 边界不被 AAC 拖缝
2) 全时间轴相邻帧重复检测（344x192 灰度，差 <0.02 记一次）⇒ 拼片不该造重复帧
3) 十个切点两侧的差值打印，确认是干净硬切
"""
import os, subprocess, sys
import numpy as np
from PIL import Image

VID = sys.argv[1]
TMP = '/data/build/dup_scan_tmp'
subprocess.run(['rm', '-rf', TMP]); os.makedirs(TMP)

r = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0',
                    '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', VID],
                   capture_output=True, text=True)
pts = sorted(float(x) for x in r.stdout.split())
n = len(pts)
step = 1 / 24.0
bad = [(i, round(pts[i] - pts[i - 1], 6)) for i in range(1, n) if abs((pts[i] - pts[i - 1]) - step) > 0.0005]
print('包数=%d 首=%.6f 末=%.6f 理论末=%.6f' % (n, pts[0], pts[-1], (n - 1) * step))
print('pts 间隔异常 %d 处: %s' % (len(bad), bad[:8]))

subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', VID, '-vf', 'scale=344:192,format=gray',
                '-vsync', '0', os.path.join(TMP, '%05d.pgm')], capture_output=True)
files = sorted(x for x in os.listdir(TMP) if x.endswith('.pgm'))
print('抽帧=%d' % len(files))
prev = np.asarray(Image.open(os.path.join(TMP, files[0])).convert('L'), dtype=np.float32)
rep = []
for i in range(1, len(files)):
    cur = np.asarray(Image.open(os.path.join(TMP, files[i])).convert('L'), dtype=np.float32)
    d = float(np.abs(cur.astype(np.int16) - prev.astype(np.int16)).mean())
    if d < 0.02:
        rep.append((i, round(d, 4)))
    if i < len(files) - 1:
        prev = cur
print('相邻近重复帧(差<0.02) %d 处: %s' % (len(rep), rep[:12]))

# 切点必须由调用方显式给（10-30 订正：原先写死 EP2 的十个累计帧号，换集直接拿旧边界出"切点帧差"=假判词）
# 用法：dup_scan.py <成片mp4> [累计切点，逗号分隔(=每段帧数前缀和，不含0与总和)]
CUTS = [int(x) for x in sys.argv[2].split(',')] if len(sys.argv) > 2 and sys.argv[2] else []
if not CUTS:
    print('警告：未给累计切点 ⇒ 跳过"切点两侧帧差"与"重复帧是否落在边界"两项（不许拿旧集边界凑）')

def img(k):
    return np.asarray(Image.open(os.path.join(TMP, files[k])).convert('L'), dtype=np.float32)

if CUTS:
    print('切点两侧帧差（应远大于 0.02=干净硬切）：')
    out = []
    for c in CUTS:
        d = float(np.abs(img(c).astype(np.int16) - img(c - 1).astype(np.int16)).mean())
        out.append('%d:%.2f' % (c, d))
    print('   ' + '  '.join(out))
    onb = [r for r in rep if r[0] in set(CUTS)]
    print('落在切点上的近重复帧 %d 处: %s（要求 0；非切点处的近重复=内容本身静止，另计）' % (len(onb), onb[:8]))
    # 按段落归桶：只给"哪个段里密集"，静止内容（幕布/纸面特写）自己会显形，不用肉眼数 83 对
    edges = [0] + list(CUTS) + [len(files)]
    print('近重复帧按段分布（区间=段内帧号，密集段需肉眼确认是"内容静止"还是"段头重演"）：')
    for i in range(len(edges) - 1):
        lo, hi = edges[i], edges[i + 1]
        c = [r[0] for r in rep if lo <= r[0] < hi]
        if c:
            print('   [%4d,%4d) 共 %d 处  首末=%s' % (lo, hi, len(c), '%d..%d' % (c[0], c[-1]) if c else '-'))
