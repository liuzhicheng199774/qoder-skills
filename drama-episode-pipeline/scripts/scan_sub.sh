#!/bin/bash
# 全片底部条带白字扫描：判定字幕真实出现在哪些帧段（含飘窗检测）
# 用法: bash scan_sub.sh <视频文件> [标签] [网格1080|768]
# 尺子口径见 references/04-qc.md：禁降采样、灰阶>200、cnt>100 记一段。
# 网格必显式给：条带坐标随交付画幅变（10-30 EP3 走 1376x768，拿 1080 条带扫=白扫）。
set -u
f="${1:?用法: scan_sub.sh <视频文件> [标签] [1080|768]}"
tag="${2:-scan}"
grid="${3:-1080}"
if [ "$grid" = "768" ]; then
  w=1296; h=100; x=40; y=640    # 底部字幕条带（1376x768，MarginV 58 + 40px 字高）
else
  w=1320; h=160; x=300; y=800   # 底部字幕条带（1920x1080）
fi
raw="/tmp/comp/scan_${tag}.raw"
mkdir -p /tmp/comp
ffmpeg -hide_banner -loglevel error -i "$f" \
  -vf "crop=${w}:${h}:${x}:${y},format=gray" -f rawvideo -y "$raw"
python3 - "$tag" "$raw" "$w" "$h" <<'PY'
import sys, os, numpy as np
tag, p = sys.argv[1], sys.argv[2]
if not os.path.exists(p) or os.path.getsize(p) == 0:
    print("无数据"); sys.exit()
w, h = int(sys.argv[3]), int(sys.argv[4])
buf = np.fromfile(p, dtype=np.uint8)
n = len(buf) // (w*h)
runs, cur = [], None
for i in range(n):
    a = buf[i*w*h:(i+1)*w*h]
    c = int((a > 200).sum())
    if c > 100:
        cur = [i, i, c] if cur is None else (cur.__setitem__(1, i), cur.__setitem__(2, max(cur[2], c)), cur)[2]
    elif cur is not None:
        runs.append(tuple(cur)); cur = None
if cur is not None: runs.append(tuple(cur))
print(f"[{tag}] n={n} 帧")
for f0, f1, mc in runs:
    print(f"  白字段 帧{f0}-{f1} t={f0/24:.3f}-{(f1+1)/24:.3f} maxcnt={mc}")
if not runs: print("  (全片无白字段)")
PY
